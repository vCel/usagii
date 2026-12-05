//! S11.10: navigation command core contract (R2, A1.1).
//!
//! Public API in `usagii_lib::preview_com` (all return `Result<(), String>`):
//! - `tab_back<'a>(tabs: &TabRegistry, tab_id: &str, can_go_back: bool, port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>)`
//! - `tab_forward<'a>(tabs: &TabRegistry, tab_id: &str, can_go_forward: bool, port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>)`
//! - `tab_reload<'a>(tabs: &TabRegistry, tab_id: &str, port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>)`
//! - `tab_stop<'a>(tabs: &TabRegistry, tab_id: &str, port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>)`
//! - `tab_hard_reload<V: PeerVerifier, B: CdpTransportBackend>(tabs: &TabRegistry, tab_id: &str, broker: &PreviewCdpBroker<V, B>, peer: &BrokerPeer, session_handle: &str)`
//!
//! History flags are from trusted per-tab state, not IPC arguments. Only the
//! active tab is eligible. Errors are `forbidden_target` for an invalid label,
//! `unknown_target` for an inactive/missing target or missing port, and
//! `operation_failed` for unavailable history or COM failure. Hard reload
//! returns only the broker error code, never its message.

use serde_json::{json, Value};
use std::sync::Mutex;
use usagii_lib::preview_broker::{
    BrokerError, BrokerErrorCode, BrokerPeer, CdpTransportBackend, IsolationProof,
    PreviewCdpBroker, SameUserPeerVerifier,
};
use usagii_lib::preview_com::{
    tab_back, tab_forward, tab_hard_reload, tab_reload, tab_stop, FakePreviewCom, PermissionKind,
    PreviewComPort,
};
use usagii_lib::preview_tabs::TabRegistry;

const URL: &str = "https://example.test/?token=private";
const RAW_ERROR: &str = "backend failure at https://example.test/?token=private";
const SESSION: &str = "nav-session";

fn two_tabs() -> (TabRegistry, String, String) {
    let mut tabs = TabRegistry::new();
    let first = tabs.open(URL).unwrap();
    let second = tabs.open(URL).unwrap();
    (tabs, first, second)
}

#[test]
fn com_commands_dispatch_only_to_the_active_tab_and_follow_a_switch() {
    let (mut tabs, first, second) = two_tabs();
    let first_port = FakePreviewCom::new();
    let second_port = FakePreviewCom::new();
    let resolve = |label: &str| -> Option<&dyn PreviewComPort> {
        if label == first {
            Some(&first_port)
        } else if label == second {
            Some(&second_port)
        } else {
            None
        }
    };

    assert_eq!(tab_back(&tabs, &second, true, resolve), Ok(()));
    assert_eq!(tab_forward(&tabs, &second, true, resolve), Ok(()));
    assert_eq!(tab_reload(&tabs, &second, resolve), Ok(()));
    assert_eq!(tab_stop(&tabs, &second, resolve), Ok(()));
    assert_eq!(
        second_port.calls(),
        ["go_back", "go_forward", "reload", "stop"]
    );
    assert!(first_port.calls().is_empty());

    tabs.switch(&first).unwrap();
    let inactive = Err("unknown_target".to_string());
    assert_eq!(tab_back(&tabs, &second, true, resolve), inactive);
    assert_eq!(tab_forward(&tabs, &second, true, resolve), inactive);
    assert_eq!(tab_reload(&tabs, &second, resolve), inactive);
    assert_eq!(tab_stop(&tabs, &second, resolve), inactive);
    assert_eq!(tab_reload(&tabs, &first, resolve), Ok(()));
    assert_eq!(first_port.calls(), ["reload"]);
    assert_eq!(
        second_port.calls(),
        ["go_back", "go_forward", "reload", "stop"]
    );
}

#[test]
fn unavailable_history_is_rejected_without_calling_com() {
    let (tabs, _, active) = two_tabs();
    let port = FakePreviewCom::new();
    let resolve = |_: &str| -> Option<&dyn PreviewComPort> { Some(&port) };

    assert_eq!(
        tab_back(&tabs, &active, false, resolve),
        Err("operation_failed".to_string())
    );
    assert_eq!(
        tab_forward(&tabs, &active, false, resolve),
        Err("operation_failed".to_string())
    );
    assert!(port.calls().is_empty());
}

struct FailingNavigationPort;

impl PreviewComPort for FailingNavigationPort {
    fn can_go_back(&self) -> bool {
        true
    }
    fn can_go_forward(&self) -> bool {
        true
    }
    fn go_back(&self) -> Result<(), String> {
        Err(RAW_ERROR.to_string())
    }
    fn go_forward(&self) -> Result<(), String> {
        Err(RAW_ERROR.to_string())
    }
    fn reload(&self) -> Result<(), String> {
        Err(RAW_ERROR.to_string())
    }
    fn stop(&self) -> Result<(), String> {
        Err(RAW_ERROR.to_string())
    }
    fn favicon(&self) -> Result<String, String> {
        unreachable!()
    }
    fn find(&self, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn clear_data(&self) -> Result<(), String> {
        unreachable!()
    }
    fn set_theme(&self, _: &str) -> Result<(), String> {
        unreachable!()
    }
    fn set_zoom(&self, _: f64) -> Result<(), String> {
        unreachable!()
    }
    fn new_window_requested(&self, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn permission(&self, _: PermissionKind) -> Result<String, String> {
        unreachable!()
    }
    fn subscribe_events(&self) -> Result<(), String> {
        unreachable!()
    }
}

#[test]
fn com_navigation_errors_are_code_only() {
    let (tabs, _, active) = two_tabs();
    let port = FailingNavigationPort;
    let resolve = |_: &str| -> Option<&dyn PreviewComPort> { Some(&port) };
    let failure = Err("operation_failed".to_string());

    assert_eq!(tab_back(&tabs, &active, true, resolve), failure);
    assert_eq!(tab_forward(&tabs, &active, true, resolve), failure);
    assert_eq!(tab_reload(&tabs, &active, resolve), failure);
    assert_eq!(tab_stop(&tabs, &active, resolve), failure);
    assert_eq!(
        tab_reload(&tabs, URL, resolve),
        Err("forbidden_target".to_string())
    );
    assert_eq!(
        tab_reload(&tabs, &active, |_| None),
        Err("unknown_target".to_string())
    );
}

#[derive(Default)]
struct RecordingCdpBackend {
    calls: Mutex<Vec<(String, Value)>>,
    fail: bool,
}

impl CdpTransportBackend for &RecordingCdpBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.calls.lock().unwrap().push((
            method.to_string(),
            serde_json::from_str(params_json).unwrap(),
        ));
        if self.fail {
            return Err(BrokerError {
                code: BrokerErrorCode::CdpFailed,
                message: RAW_ERROR.to_string(),
            });
        }
        Ok("{}".to_string())
    }
}

fn peer() -> BrokerPeer {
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
    backend: &'a RecordingCdpBackend,
) -> PreviewCdpBroker<SameUserPeerVerifier, &'a RecordingCdpBackend> {
    let nonce = format!("nav-nonce-{target}");
    let broker = PreviewCdpBroker::new(
        SameUserPeerVerifier {
            expected_sid: peer.sid.clone(),
            expected_session_id: peer.session_id,
            expected_pid: Some(peer.pid),
        },
        backend,
        target.to_string(),
        nonce.clone(),
        IsolationProof {
            separate_user_data_dir: true,
            zero_capabilities: true,
            no_debug_port: true,
            no_app_global_debug_flag: true,
            brokered_pipe_only: true,
        },
    );
    broker.attach(peer, target, SESSION, &nonce).unwrap();
    broker
}

#[test]
fn hard_reload_uses_the_authenticated_broker_for_the_active_tab() {
    let (mut tabs, first, second) = two_tabs();
    let peer = peer();
    let first_backend = RecordingCdpBackend::default();
    let second_backend = RecordingCdpBackend::default();
    let first_broker = attached_broker(&first, &peer, &first_backend);
    let second_broker = attached_broker(&second, &peer, &second_backend);
    let reload = [("Page.reload".to_string(), json!({"ignoreCache": true}))];

    assert_eq!(
        tab_hard_reload(&tabs, &second, &second_broker, &peer, SESSION),
        Ok(())
    );
    assert_eq!(*second_backend.calls.lock().unwrap(), reload);
    assert!(first_backend.calls.lock().unwrap().is_empty());

    tabs.switch(&first).unwrap();
    let unknown = Err("unknown_target".to_string());
    assert_eq!(
        tab_hard_reload(&tabs, &second, &second_broker, &peer, SESSION),
        unknown
    );
    assert_eq!(
        tab_hard_reload(&tabs, &first, &second_broker, &peer, SESSION),
        unknown
    );
    assert_eq!(
        tab_hard_reload(&tabs, &first, &first_broker, &peer, SESSION),
        Ok(())
    );
    assert_eq!(*first_backend.calls.lock().unwrap(), reload);
    assert_eq!(*second_backend.calls.lock().unwrap(), reload);
}

#[test]
fn hard_reload_returns_only_the_broker_error_code() {
    let (tabs, _, active) = two_tabs();
    let peer = peer();
    let backend = RecordingCdpBackend {
        fail: true,
        ..Default::default()
    };
    let broker = attached_broker(&active, &peer, &backend);

    assert_eq!(
        tab_hard_reload(&tabs, &active, &broker, &peer, "wrong-session"),
        Err("unauthorized_peer".to_string())
    );
    assert!(backend.calls.lock().unwrap().is_empty());
    assert_eq!(
        tab_hard_reload(&tabs, &active, &broker, &peer, SESSION),
        Err("cdp_failed".to_string())
    );
    assert_eq!(backend.calls.lock().unwrap().len(), 1);
}
