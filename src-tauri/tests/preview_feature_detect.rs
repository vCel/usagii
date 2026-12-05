//! S11.35 RED contract: runtime COM feature detection fail-soft, DevTools `main`
//! rejection, and active-tab broker rebind across switches.

use serde_json::{json, Value};
use std::sync::Mutex;
use usagii_lib::preview_broker::{
    BrokerError, BrokerErrorCode, BrokerPeer, CdpTransportBackend, IsolationProof,
    PreviewCdpBroker, SameUserPeerVerifier,
};
use usagii_lib::preview_com::{
    detect_preview_features, find_in_page, get_favicon, open_devtools, probe_runtime_features,
    set_color_scheme, ActiveTabBrokerBinding, FakePreviewCom, FeatureAvailability,
    PreviewFeatureSupport, RuntimeFeatureFlags,
};
use usagii_lib::preview_tabs::{tab_open, tab_switch, TabRegistry};

#[derive(Default)]
struct RecordingCdpBackend {
    calls: Mutex<Vec<(String, Value)>>,
}

impl CdpTransportBackend for &RecordingCdpBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.calls.lock().unwrap().push((
            method.to_string(),
            serde_json::from_str(params_json).unwrap_or(Value::Null),
        ));
        Ok("{\"data\":\"ok\"}".to_string())
    }
}

fn test_peer() -> BrokerPeer {
    BrokerPeer {
        local: true,
        pid: std::process::id(),
        sid: "S-1-5-21-1000-2000-3000-1001".to_string(),
        session_id: 1,
    }
}

fn attached_broker<'a>(
    target: &str,
    peer: &BrokerPeer,
    nonce: &str,
    backend: &'a RecordingCdpBackend,
) -> PreviewCdpBroker<SameUserPeerVerifier, &'a RecordingCdpBackend> {
    let broker = PreviewCdpBroker::new(
        SameUserPeerVerifier {
            expected_sid: peer.sid.clone(),
            expected_session_id: peer.session_id,
            expected_pid: Some(peer.pid),
        },
        backend,
        target.to_string(),
        nonce.to_string(),
        IsolationProof {
            separate_user_data_dir: true,
            zero_capabilities: true,
            no_debug_port: true,
            no_app_global_debug_flag: true,
            brokered_pipe_only: true,
        },
    );
    broker.attach(peer, target, "annot-session", nonce).unwrap();
    broker
}

#[test]
fn runtime_feature_detection_reports_explicit_unsupported_states_for_older_runtimes() {
    assert_eq!(
        detect_preview_features(RuntimeFeatureFlags {
            has_webview2_13: true,
            has_webview2_15: true,
            has_webview2_28: true,
        }),
        PreviewFeatureSupport {
            favicon: FeatureAvailability::Supported,
            theme: FeatureAvailability::Supported,
            find: FeatureAvailability::Supported,
        }
    );

    assert_eq!(
        detect_preview_features(RuntimeFeatureFlags {
            has_webview2_13: false,
            has_webview2_15: false,
            has_webview2_28: false,
        }),
        PreviewFeatureSupport {
            favicon: FeatureAvailability::Unsupported,
            theme: FeatureAvailability::Unsupported,
            find: FeatureAvailability::Unsupported,
        }
    );

    let port = FakePreviewCom::new();
    port.set_runtime_features(RuntimeFeatureFlags {
        has_webview2_13: false,
        has_webview2_15: false,
        has_webview2_28: false,
    });

    assert_eq!(
        probe_runtime_features(&port, "preview-0"),
        Ok(PreviewFeatureSupport {
            favicon: FeatureAvailability::Unsupported,
            theme: FeatureAvailability::Unsupported,
            find: FeatureAvailability::Unsupported,
        })
    );
    assert_eq!(
        get_favicon(&port, "preview-0"),
        Err("favicon_unsupported".to_string())
    );
    assert_eq!(
        set_color_scheme(&port, "preview-0", "dark"),
        Err("theme_unsupported".to_string())
    );
    assert_eq!(
        find_in_page(&port, "preview-0", "needle"),
        Err("find_unsupported".to_string())
    );

    assert_eq!(
        probe_runtime_features(&port, "main"),
        Err("forbidden_target".to_string())
    );
    assert_eq!(
        get_favicon(&port, "main"),
        Err("forbidden_target".to_string())
    );
}

#[test]
fn devtools_never_opens_for_main_or_unrecognized_labels() {
    for target in ["main", "preview", "*", "", "preview-abc"] {
        assert_eq!(
            open_devtools(target, true, |_| panic!(
                "must never open devtools for {target}"
            )),
            Err("forbidden_target".to_string())
        );
    }
    assert_eq!(open_devtools("preview-0", true, |_| Ok(())), Ok(()));
}

#[test]
fn broker_and_annotation_path_reaches_the_active_tab_after_a_switch() {
    let mut registry = TabRegistry::new();
    let first = tab_open(&mut registry, "https://example.test/one", 16).unwrap();
    let second = tab_open(&mut registry, "https://example.test/two", 16).unwrap();

    let mut binding = ActiveTabBrokerBinding::new("nonce-init".to_string());
    let mut rebound: Option<(String, String)> = None;
    tab_switch(&mut registry, &first, &mut |active, nonce| {
        rebound = Some((active.to_string(), nonce.to_string()));
    })
    .unwrap();
    let (rebound_id, rebound_nonce) = rebound.take().unwrap();
    binding
        .rebind(&registry, &rebound_id, rebound_nonce)
        .expect("rebind to first");
    assert_eq!(binding.active_target(), Some(first.as_str()));

    let peer = test_peer();
    let first_backend = RecordingCdpBackend::default();
    let second_backend = RecordingCdpBackend::default();
    let first_broker = attached_broker(&first, &peer, binding.attach_nonce(), &first_backend);

    // Switch to second tab and rebind broker nonce.
    tab_switch(&mut registry, &second, &mut |active, nonce| {
        rebound = Some((active.to_string(), nonce.to_string()));
    })
    .unwrap();
    let (rebound_id, rebound_nonce) = rebound.take().unwrap();
    binding
        .rebind(&registry, &rebound_id, rebound_nonce)
        .expect("rebind to second");
    assert_eq!(binding.active_target(), Some(second.as_str()));
    let second_broker = attached_broker(&second, &peer, binding.attach_nonce(), &second_backend);

    let resolve = |target: &str| {
        if target == first {
            Some(&first_broker)
        } else if target == second {
            Some(&second_broker)
        } else {
            None
        }
    };

    let result = binding.route_broker_call(
        &registry,
        resolve,
        &peer,
        "annot-session",
        "Page.captureScreenshot",
        r#"{"format":"png"}"#,
    );
    assert!(result.is_ok());
    assert!(first_backend.calls.lock().unwrap().is_empty());
    assert_eq!(
        *second_backend.calls.lock().unwrap(),
        vec![(
            "Page.captureScreenshot".to_string(),
            json!({"format": "png"})
        )]
    );

    // If registry switches away without updating the binding, stale broker calls fail closed.
    registry.switch(&first).unwrap();
    assert_eq!(
        binding.route_broker_call(
            &registry,
            resolve,
            &peer,
            "annot-session",
            "Page.captureScreenshot",
            "{}",
        ),
        Err("unknown_target".to_string())
    );
    let _ = BrokerErrorCode::UnknownTarget;
}
