//! Behavioral specification for M5 isolated WebView2 preview & authenticated CDP broker (S5.2).

use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ClientOptions;

use usagii_lib::preview::{preview_data_directory, WRY_DEFAULT_ARGS};
use usagii_lib::preview_broker::{
    assert_all_capabilities_exclude_preview, evaluate_isolation_verdict, is_allowed_preview_url,
    parse_broker_frame, production_preview_browser_args, validate_preview_data_directory,
    BrokerError, BrokerErrorCode, BrokerPeer, CdpTransportBackend, IsolationProof,
    IsolationVerdict, PeerVerifier, PreviewCdpBroker, Win32PipeBrokerServer,
    PREVIEW_BROKER_MESSAGE_TYPES, PREVIEW_BROKER_VERSION,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrokerFixture {
    protocol_version: i64,
    message_types: Vec<String>,
    cases: Vec<BrokerFixtureCase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrokerFixtureCase {
    name: String,
    raw: String,
    expect_envelope: String,
}

const BROKER_FIXTURE: &str = include_str!("../../packages/shared/fixtures/preview-broker-v1.json");

struct ExpectedPeerVerifier {
    expected_sid: String,
    expected_pid: u32,
    expected_session: u32,
}

impl PeerVerifier for ExpectedPeerVerifier {
    fn verify_peer(&self, peer: &BrokerPeer) -> Result<(), BrokerError> {
        if !peer.local
            || peer.sid != self.expected_sid
            || peer.pid != self.expected_pid
            || peer.session_id != self.expected_session
        {
            return Err(BrokerError {
                code: BrokerErrorCode::UnauthorizedPeer,
                message: "peer verification failed".to_string(),
            });
        }
        Ok(())
    }
}

struct RecordingCdpBackend {
    calls: AtomicUsize,
}

impl RecordingCdpBackend {
    fn new() -> Self {
        Self {
            calls: AtomicUsize::new(0),
        }
    }

    fn call_count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl CdpTransportBackend for RecordingCdpBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if method == "Target.getTargets" {
            return Ok(
                r#"{"targetInfos":[{"targetId":"preview-1","type":"page","url":"http://127.0.0.1:4173/"},{"targetId":"main","type":"page","url":"http://tauri.localhost/"}]}"#
                    .to_string(),
            );
        }
        Ok(format!(
            r#"{{"method":"{method}","echoLen":{}}}"#,
            params_json.len()
        ))
    }
}

fn proven_isolation() -> IsolationProof {
    IsolationProof {
        separate_user_data_dir: true,
        zero_capabilities: true,
        no_debug_port: true,
        no_app_global_debug_flag: true,
        brokered_pipe_only: true,
    }
}

fn trusted_peer() -> BrokerPeer {
    BrokerPeer {
        local: true,
        pid: std::process::id(),
        sid: "S-1-5-21-1000-2000-3000-1001".to_string(),
        session_id: 1,
    }
}

#[test]
fn isolation_proof_is_proven_only_when_every_invariant_holds() {
    assert_eq!(
        evaluate_isolation_verdict(&proven_isolation()),
        IsolationVerdict::Proven
    );

    let cases = [
        IsolationProof {
            separate_user_data_dir: false,
            ..proven_isolation()
        },
        IsolationProof {
            zero_capabilities: false,
            ..proven_isolation()
        },
        IsolationProof {
            no_debug_port: false,
            ..proven_isolation()
        },
        IsolationProof {
            no_app_global_debug_flag: false,
            ..proven_isolation()
        },
        IsolationProof {
            brokered_pipe_only: false,
            ..proven_isolation()
        },
    ];
    for proof in cases {
        assert!(
            matches!(evaluate_isolation_verdict(&proof), IsolationVerdict::Blocked(ref r) if !r.is_empty()),
            "incomplete isolation proof must block"
        );
    }
}

#[test]
fn packaged_capabilities_data_dir_and_browser_args_preserve_isolation() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    assert_all_capabilities_exclude_preview(&manifest_dir.join("capabilities"))
        .expect("real capability files must exclude preview and wildcard");

    let base = Path::new(r"C:\Users\demo\AppData\Local\Usagii");
    let main_dir = base.join("main-webview2");
    let preview_dir = preview_data_directory(base);
    validate_preview_data_directory(&main_dir, &preview_dir)
        .expect("distinct preview directory must pass");
    assert!(
        validate_preview_data_directory(&main_dir, &main_dir).is_err(),
        "shared user-data directory must be rejected"
    );

    let args = production_preview_browser_args();
    assert!(args.contains(WRY_DEFAULT_ARGS));
    assert!(!args.contains("--remote-debugging-port"));
    assert!(!args.contains("--user-data-dir"));
}

#[test]
fn broker_fails_closed_when_isolation_is_blocked() {
    let backend = Arc::new(RecordingCdpBackend::new());
    let broker = PreviewCdpBroker::new(
        ExpectedPeerVerifier {
            expected_sid: trusted_peer().sid,
            expected_pid: trusted_peer().pid,
            expected_session: trusted_peer().session_id,
        },
        RecordingCdpBackendWrapper(Arc::clone(&backend)),
        "preview-1".to_string(),
        "nonce-12345678".to_string(),
        IsolationProof {
            no_debug_port: false,
            ..proven_isolation()
        },
    );

    let err = broker
        .attach(&trusted_peer(), "preview-1", "sess-1", "nonce-12345678")
        .expect_err("blocked isolation must fail closed");
    assert_eq!(err.code, BrokerErrorCode::AutomationBlocked);
    assert_eq!(backend.call_count(), 0);
}

#[test]
fn broker_verifies_peer_nonce_target_and_exclusive_attachment() {
    let backend = Arc::new(RecordingCdpBackend::new());
    let peer = trusted_peer();
    let broker = PreviewCdpBroker::new(
        ExpectedPeerVerifier {
            expected_sid: peer.sid.clone(),
            expected_pid: peer.pid,
            expected_session: peer.session_id,
        },
        RecordingCdpBackendWrapper(Arc::clone(&backend)),
        "preview-1".to_string(),
        "nonce-12345678".to_string(),
        proven_isolation(),
    );

    assert!(!broker.is_target_attached("preview-1"));

    let wrong_sid = BrokerPeer {
        sid: "S-1-5-21-999".to_string(),
        ..peer.clone()
    };
    assert_eq!(
        broker
            .attach(&wrong_sid, "preview-1", "sess-1", "nonce-12345678")
            .unwrap_err()
            .code,
        BrokerErrorCode::UnauthorizedPeer
    );
    assert_eq!(
        broker
            .attach(&peer, "preview-1", "sess-1", "wrong-nonce")
            .unwrap_err()
            .code,
        BrokerErrorCode::UnauthorizedPeer
    );
    assert_eq!(
        broker
            .attach(&peer, "main", "sess-1", "nonce-12345678")
            .unwrap_err()
            .code,
        BrokerErrorCode::ForbiddenTarget
    );
    assert_eq!(backend.call_count(), 0);
    assert!(!broker.is_target_attached("preview-1"));

    broker
        .attach(&peer, "preview-1", "sess-1", "nonce-12345678")
        .expect("authorized first attach must succeed");
    assert!(broker.is_target_attached("preview-1"));
    assert!(!broker.is_target_attached("preview-2"));

    // Second attach fails closed while active.
    assert_eq!(
        broker
            .attach(&peer, "preview-1", "sess-2", "nonce-12345678")
            .unwrap_err()
            .code,
        BrokerErrorCode::AlreadyAttached
    );

    let res = broker
        .call_cdp(
            &peer,
            "preview-1",
            "sess-1",
            "Runtime.evaluate",
            r#"{"expression":"1+1"}"#,
        )
        .expect("authorized CDP call must succeed");
    assert!(res.contains("Runtime.evaluate"));
    assert_eq!(backend.call_count(), 1);

    // Detach releases the exclusive lock; a subsequent attach succeeds.
    broker
        .detach(&peer, "preview-1", "sess-1")
        .expect("detach must succeed");
    assert!(!broker.is_target_attached("preview-1"));
    broker
        .attach(&peer, "preview-1", "sess-2", "nonce-12345678")
        .expect("attach after detach must succeed");
    assert!(broker.is_target_attached("preview-1"));
    broker.drop_connection("sess-2");
    assert!(!broker.is_target_attached("preview-1"));
    broker
        .attach(&peer, "preview-1", "sess-3", "nonce-12345678")
        .expect("attach after connection drop must succeed");
}

#[test]
fn broker_blocks_trusted_shell_origins_and_hides_main_target() {
    for forbidden in [
        "http://tauri.localhost/",
        "https://tauri.localhost/index.html",
        "tauri://localhost/",
        "http://localhost:1420/",
        "http://127.0.0.1:1420/app",
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
    ] {
        assert!(
            !is_allowed_preview_url(forbidden),
            "must block forbidden URL {forbidden}"
        );
    }
    assert!(is_allowed_preview_url("http://127.0.0.1:4173/"));
    assert!(is_allowed_preview_url("http://localhost:3000/dashboard"));

    let backend = Arc::new(RecordingCdpBackend::new());
    let peer = trusted_peer();
    let broker = PreviewCdpBroker::new(
        ExpectedPeerVerifier {
            expected_sid: peer.sid.clone(),
            expected_pid: peer.pid,
            expected_session: peer.session_id,
        },
        RecordingCdpBackendWrapper(Arc::clone(&backend)),
        "preview-1".to_string(),
        "nonce-12345678".to_string(),
        proven_isolation(),
    );
    broker
        .attach(&peer, "preview-1", "sess-1", "nonce-12345678")
        .expect("attach");

    let nav_err = broker
        .call_cdp(
            &peer,
            "preview-1",
            "sess-1",
            "Page.navigate",
            r#"{"url":"http://tauri.localhost/"}"#,
        )
        .expect_err("navigating preview to trusted shell must fail closed");
    assert_eq!(nav_err.code, BrokerErrorCode::ForbiddenTarget);
    assert_eq!(backend.call_count(), 0);

    let targets_json = broker
        .call_cdp(&peer, "preview-1", "sess-1", "Target.getTargets", "{}")
        .expect("Target.getTargets must succeed");
    assert!(targets_json.contains("preview-1"));
    assert!(
        !targets_json.contains("tauri.localhost"),
        "trusted shell target must be filtered out"
    );
    assert!(
        !targets_json.contains(r#""targetId":"main""#),
        "main window target must never be exposed"
    );
}

struct FakePreviewWindowBackend {
    existing: bool,
    build_error: Option<String>,
}

impl usagii_lib::preview::PreviewWindowBackend for FakePreviewWindowBackend {
    fn has_existing_window(&self) -> bool {
        self.existing
    }
    fn build_window(&self, url: &str, dir: &std::path::Path, args: &str) -> Result<(), String> {
        assert!(url.starts_with("http"));
        assert!(dir.ends_with("preview-webview2"));
        assert!(!args.contains("--remote-debugging-port"));
        match &self.build_error {
            Some(err) => Err(err.clone()),
            None => Ok(()),
        }
    }
    fn call_cdp(&self, method: &str, params_json: &str) -> Result<String, String> {
        Ok(format!("{method}:{params_json}"))
    }
    fn subscribe_event(
        &self,
        _event_name: &str,
        _tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
    ) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn injectable_preview_window_helpers_cover_all_branches_from_integration_target() {
    use usagii_lib::preview::ensure_isolated_preview_window_with;

    let base = std::path::PathBuf::from(r"C:\app");
    let main = base.join("main-webview2");
    let backend = FakePreviewWindowBackend {
        existing: false,
        build_error: None,
    };
    ensure_isolated_preview_window_with(&backend, "https://example.com/", &main, &base)
        .expect("valid URL builds through the fake backend");

    let existing = FakePreviewWindowBackend {
        existing: true,
        build_error: None,
    };
    ensure_isolated_preview_window_with(&existing, "https://example.com/", &main, &base)
        .expect("existing window is reused");

    for bad in ["http://tauri.localhost/", "not a url"] {
        let backend = FakePreviewWindowBackend {
            existing: false,
            build_error: None,
        };
        assert!(ensure_isolated_preview_window_with(&backend, bad, &main, &base).is_err());
    }

    let failing = FakePreviewWindowBackend {
        existing: false,
        build_error: Some("synthetic build failure".to_string()),
    };
    assert!(
        ensure_isolated_preview_window_with(&failing, "https://example.com/", &main, &base)
            .is_err()
    );

    // Exercise the fake backend's CDP/event ports in this binary too, so the
    // library (non-test cfg) copies of the generic helpers are covered here.
    use usagii_lib::preview::PreviewWindowBackend;
    assert_eq!(
        backend.call_cdp("Runtime.evaluate", "{}").expect("cdp"),
        "Runtime.evaluate:{}"
    );
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    assert!(backend
        .subscribe_event("Runtime.consoleAPICalled", tx)
        .is_ok());
}

#[test]
fn broker_error_codes_and_same_user_peer_verifier_cover_all_branches() {
    use usagii_lib::preview_broker::SameUserPeerVerifier;

    // Every error-code string plus Display/Error formatting.
    let codes = [
        BrokerErrorCode::AutomationBlocked,
        BrokerErrorCode::AlreadyAttached,
        BrokerErrorCode::UnauthorizedPeer,
        BrokerErrorCode::ForbiddenTarget,
        BrokerErrorCode::UnknownTarget,
        BrokerErrorCode::InvalidMethod,
        BrokerErrorCode::CdpFailed,
        BrokerErrorCode::Malformed,
        BrokerErrorCode::UnsupportedVersion,
        BrokerErrorCode::Disconnected,
    ];
    for code in codes {
        let err = BrokerError {
            code,
            message: "synthetic".to_string(),
        };
        assert_eq!(err.to_string(), format!("{}: synthetic", err.code.as_str()));
        let _: &dyn std::error::Error = &err;
    }

    // SameUserPeerVerifier: local/SID/session mismatches, PID constraint, success.
    let peer = trusted_peer();
    let verifier = SameUserPeerVerifier {
        expected_sid: peer.sid.clone(),
        expected_session_id: peer.session_id,
        expected_pid: Some(peer.pid),
    };
    assert!(verifier.verify_peer(&peer).is_ok());
    let mismatches = [
        BrokerPeer {
            local: false,
            ..peer.clone()
        },
        BrokerPeer {
            sid: "S-1-5-21-other".to_string(),
            ..peer.clone()
        },
        BrokerPeer {
            session_id: peer.session_id + 1,
            ..peer.clone()
        },
        BrokerPeer {
            pid: peer.pid + 1,
            ..peer.clone()
        },
    ];
    for bad in mismatches {
        assert_eq!(
            verifier.verify_peer(&bad).unwrap_err().code,
            BrokerErrorCode::UnauthorizedPeer
        );
    }
    let no_pid = SameUserPeerVerifier {
        expected_sid: peer.sid.clone(),
        expected_session_id: peer.session_id,
        expected_pid: None,
    };
    assert!(no_pid
        .verify_peer(&BrokerPeer {
            pid: peer.pid + 1,
            ..peer
        })
        .is_ok());
}

#[test]
fn isolation_helpers_cover_rejection_branches() {
    // Capability checker error and rejection branches (preview.rs helper).
    assert!(usagii_lib::preview::assert_capability_excludes_preview("not json").is_err());
    assert!(usagii_lib::preview::assert_capability_excludes_preview(r#"{"other":[]}"#).is_err());
    assert!(
        usagii_lib::preview::assert_capability_excludes_preview(r#"{"windows":["preview"]}"#)
            .is_err()
    );
    assert!(
        usagii_lib::preview::assert_capability_excludes_preview(r#"{"windows":["main"]}"#).is_ok()
    );

    // Directory audit error branches.
    let dir = std::env::temp_dir().join(format!("usagii-cap-audit-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    assert!(assert_all_capabilities_exclude_preview(&dir).is_err());
    std::fs::create_dir_all(&dir).expect("create temp capability dir");
    assert!(assert_all_capabilities_exclude_preview(&dir).is_err());
    std::fs::write(dir.join("cap.json"), r#"{"windows":["*"]}"#).expect("write capability");
    assert!(assert_all_capabilities_exclude_preview(&dir).is_err());
    std::fs::write(dir.join("cap.json"), r#"{"windows":["main"]}"#).expect("write capability");
    assert!(assert_all_capabilities_exclude_preview(&dir).is_ok());
    let _ = std::fs::remove_dir_all(&dir);

    // Data-directory rejection branches.
    assert!(validate_preview_data_directory(Path::new(""), Path::new("preview")).is_err());
    assert!(validate_preview_data_directory(Path::new("main"), Path::new("")).is_err());
    assert!(validate_preview_data_directory(Path::new("same"), Path::new("same")).is_err());
    assert!(validate_preview_data_directory(Path::new("app"), Path::new("app/preview")).is_err());
    assert!(validate_preview_data_directory(Path::new("app/preview"), Path::new("app")).is_err());

    // URL filter rejection branches.
    assert!(!is_allowed_preview_url("not a url"));
    assert!(!is_allowed_preview_url("https://main.tauri.localhost/"));
    assert!(!is_allowed_preview_url("http://[::1]:1420/"));
    assert!(!is_allowed_preview_url("file:///C:/Windows/win.ini"));
    // http(s) scheme with no host exercises the host_str() failure branch.
    assert!(!is_allowed_preview_url("http://"));

    // A clean capability JSON exercises the checked-file counting branch.
    let cap_dir = std::env::temp_dir().join(format!("usagii-cap-ok-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&cap_dir);
    std::fs::create_dir_all(&cap_dir).expect("create clean capability dir");
    std::fs::write(cap_dir.join("cap.json"), r#"{"windows":["main"]}"#)
        .expect("write clean capability");
    assert!(assert_all_capabilities_exclude_preview(&cap_dir).is_ok());
    let _ = std::fs::remove_dir_all(&cap_dir);
}

#[test]
fn broker_protocol_matches_compat_fixture() {
    let fixture: BrokerFixture =
        serde_json::from_str(BROKER_FIXTURE).expect("broker fixture must parse");
    assert_eq!(PREVIEW_BROKER_VERSION, fixture.protocol_version);
    let mut ours: Vec<&str> = PREVIEW_BROKER_MESSAGE_TYPES.to_vec();
    let mut theirs: Vec<&str> = fixture.message_types.iter().map(String::as_str).collect();
    ours.sort_unstable();
    theirs.sort_unstable();
    assert_eq!(ours, theirs);

    for c in fixture.cases {
        let outcome = match parse_broker_frame(&c.raw) {
            Ok(_) => "ok",
            Err(e) => e.code.as_str(),
        };
        assert_eq!(outcome, c.expect_envelope, "case {}", c.name);
    }
}

#[cfg(windows)]
#[tokio::test]
async fn win32_named_pipe_broker_enforces_first_instance_and_round_trips() {
    let pipe_name = format!(r"\\.\pipe\usagii-m5-broker-test-{}", std::process::id());
    let backend = Arc::new(RecordingCdpBackend::new());
    let sid = usagii_lib::user::current_user_sid().expect("current user sid");
    let session_id =
        usagii_lib::preview_broker::current_process_session_id().expect("current session id");
    let broker = Arc::new(PreviewCdpBroker::new(
        ExpectedPeerVerifier {
            expected_sid: sid,
            expected_pid: std::process::id(),
            expected_session: session_id,
        },
        RecordingCdpBackendWrapper(Arc::clone(&backend)),
        "preview-1".to_string(),
        "nonce-12345678".to_string(),
        proven_isolation(),
    ));

    let server = Win32PipeBrokerServer::bind(&pipe_name, Arc::clone(&broker))
        .await
        .expect("first pipe broker bind must succeed");
    assert!(
        Win32PipeBrokerServer::bind(&pipe_name, Arc::clone(&broker))
            .await
            .is_err(),
        "second pipe server claiming the same endpoint must fail closed"
    );

    let client = ClientOptions::new()
        .open(&pipe_name)
        .expect("client connect must succeed");
    assert!(
        ClientOptions::new().open(&pipe_name).is_err(),
        "second concurrent pipe client must fail closed"
    );
    let (reader, mut writer) = tokio::io::split(client);
    let mut lines = BufReader::new(reader).lines();

    let attach_line = "{\"v\":1,\"id\":\"req-1\",\"type\":\"broker.attach\",\"payload\":{\"targetId\":\"preview-1\",\"sessionHandle\":\"sess-pipe\",\"attachNonce\":\"nonce-12345678\"}}\n";
    writer
        .write_all(attach_line.as_bytes())
        .await
        .expect("write attach");
    writer.flush().await.expect("flush attach");

    let ack = lines
        .next_line()
        .await
        .expect("read ack")
        .expect("ack line");
    assert!(ack.contains("broker.attach.ack"));
    assert!(ack.contains(r#""isolationVerdict":"proven""#));

    let cdp_line = "{\"v\":1,\"id\":\"req-2\",\"type\":\"broker.cdp.call\",\"payload\":{\"targetId\":\"preview-1\",\"sessionHandle\":\"sess-pipe\",\"method\":\"Runtime.evaluate\",\"paramsJson\":\"{}\"}}\n";
    writer
        .write_all(cdp_line.as_bytes())
        .await
        .expect("write cdp");
    writer.flush().await.expect("flush cdp");

    let res = lines
        .next_line()
        .await
        .expect("read cdp result")
        .expect("cdp result line");
    assert!(res.contains("broker.cdp.result"));
    assert!(res.contains("Runtime.evaluate"));

    let detach_line = "{\"v\":1,\"id\":\"req-3\",\"type\":\"broker.detach\",\"payload\":{\"targetId\":\"preview-1\",\"sessionHandle\":\"sess-pipe\"}}\n";
    writer
        .write_all(detach_line.as_bytes())
        .await
        .expect("write detach");
    writer.flush().await.expect("flush detach");

    let detach_ack = lines
        .next_line()
        .await
        .expect("read detach")
        .expect("detach ack");
    assert!(
        detach_ack.contains("broker.attach.ack")
            || detach_ack.contains("broker.cdp.result")
            || detach_ack.contains("broker.detach")
    );

    drop(writer);
    drop(lines);
    server.shutdown().await;
}

struct RecordingCdpBackendWrapper(Arc<RecordingCdpBackend>);

impl CdpTransportBackend for RecordingCdpBackendWrapper {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.0.call_method(method, params_json)
    }
}
