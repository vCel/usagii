//! S11.56: the Rust half of the preview IPC contract. Every response in
//! `packages/shared/fixtures/preview-ipc-contract-v1.json` must equal what the
//! real Rust DTOs serialise to; the shared test checks the UI port against the
//! same file. Also pins the A3.1/A3.2 fixes: `tab_back`/`tab_forward` take only
//! `{ tabId }` and read can-go from the tab's port, `tab_reload`/`tab_stop`/
//! `tab_hard_reload` take an optional `tabId` that must be the active tab, and
//! `tab_open` without a url opens the blank-tab target.

use serde_json::Value;
use std::cell::RefCell;
use std::sync::Arc;
use usagii_lib::preview::{IsolationVerdict, PreviewBounds};
use usagii_lib::preview_com::{
    detect_preview_features, find_in_page, FakePreviewCom, PermissionKind, PreviewComPort,
    PreviewDeviceMetrics, RuntimeFeatureFlags,
};
use usagii_lib::preview_events::{
    emit_tab_event, KeyRelayPayload, PreviewEventKind, RecordingEventSink, TabEventFields,
    TabEventState,
};
use usagii_lib::preview_ipc::{
    build_preview_status_dto, hard_reload_target, resolve_requested_tab, tab_history_move,
    tab_open_url, tab_page_action, HistoryDirection, PageAction, TabFindOpts, BLANK_TAB_URL,
};
use usagii_lib::preview_tabs::{tab_list, tab_open, tab_open_snapshot_with_builder, TabRegistry};

const FIXTURE: &str = include_str!("../../packages/shared/fixtures/preview-ipc-contract-v1.json");
const TAB_CAP: usize = 16;
const PIPE: &str = "usagii-preview-contract";

/// Argument names (camelCase, as Tauri maps them) and whether each is required,
/// mirroring the `#[tauri::command]` signatures in `src/lib.rs`.
const RUST_COMMAND_ARGS: &[(&str, &[(&str, bool)])] = &[
    ("preview_broker_status", &[]),
    ("preview_open", &[("url", true), ("bounds", false)]),
    ("preview_navigate", &[("url", true), ("bounds", false)]),
    ("preview_set_bounds", &[("bounds", true)]),
    ("preview_set_visibility", &[("visible", true)]),
    ("preview_focus", &[("target", false)]),
    ("tab_list", &[]),
    ("tab_open", &[("url", false)]),
    ("tab_close", &[("tabId", true)]),
    ("tab_switch", &[("tabId", true)]),
    ("tab_navigate", &[("tabId", true), ("url", true)]),
    ("tab_set_bounds", &[("tabId", true), ("bounds", true)]),
    ("tab_set_visibility", &[("tabId", true), ("visible", true)]),
    ("tab_set_suspended", &[("tabId", true), ("suspended", true)]),
    ("tab_back", &[("tabId", false)]),
    ("tab_forward", &[("tabId", false)]),
    ("tab_reload", &[("tabId", false)]),
    ("tab_stop", &[("tabId", false)]),
    ("tab_hard_reload", &[("tabId", false)]),
    (
        "tab_open_devtools",
        &[("tabId", true), ("userInitiated", false)],
    ),
    ("tab_set_zoom", &[("tabId", false), ("factor", true)]),
    ("tab_clear_data", &[]),
    (
        "tab_find",
        &[("tabId", false), ("text", true), ("opts", false)],
    ),
    ("tab_set_color_scheme", &[("scheme", true)]),
    (
        "tab_set_device_metrics",
        &[("tabId", true), ("metrics", false)],
    ),
    ("open_external", &[("url", true)]),
    ("tab_capture_preview", &[("tabId", false)]),
    ("tab_runtime_capabilities", &[("tabId", true)]),
];

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("contract fixture is valid JSON")
}

fn json<T: serde::Serialize>(value: T) -> Value {
    serde_json::to_value(value).expect("DTO serialises")
}

fn blank_tab_snapshot() -> Value {
    let mut registry = TabRegistry::new();
    json(
        tab_open_snapshot_with_builder(&mut registry, &tab_open_url(None), TAB_CAP, |_, _| Ok(()))
            .expect("blank tab opens"),
    )
}

fn rust_response(command: &str) -> Value {
    match command {
        "preview_broker_status" => json(build_preview_status_dto(
            &IsolationVerdict::Blocked(vec!["separate_user_data_dir"]),
            "https://example.test/".to_string(),
            0,
            PIPE.to_string(),
            "nonce-contract-0".to_string(),
        )),
        "preview_open" => json(build_preview_status_dto(
            &IsolationVerdict::Proven,
            "https://example.test/".to_string(),
            1,
            PIPE.to_string(),
            "nonce-contract-1".to_string(),
        )),
        "preview_navigate" => json(build_preview_status_dto(
            &IsolationVerdict::Proven,
            "https://example.test/docs".to_string(),
            2,
            PIPE.to_string(),
            "nonce-contract-1".to_string(),
        )),
        "tab_list" => {
            let mut registry = TabRegistry::new();
            tab_open(&mut registry, "https://example.test/", TAB_CAP).expect("first tab");
            tab_open(&mut registry, "https://example.test/docs", TAB_CAP).expect("second tab");
            json(tab_list(&registry, "main").expect("main may list tabs"))
        }
        "tab_open" => blank_tab_snapshot(),
        "tab_find" => json(
            find_in_page(&FakePreviewCom::new(), "preview-1", "Example").expect("find succeeds"),
        ),
        "tab_capture_preview" => json("data:image/jpeg;base64,AA=="),
        "tab_runtime_capabilities" => json(detect_preview_features(RuntimeFeatureFlags::default())),
        "preview_set_bounds"
        | "preview_set_visibility"
        | "preview_focus"
        | "tab_close"
        | "tab_switch"
        | "tab_navigate"
        | "tab_set_bounds"
        | "tab_set_visibility"
        | "tab_set_suspended"
        | "tab_back"
        | "tab_forward"
        | "tab_reload"
        | "tab_stop"
        | "tab_hard_reload"
        | "tab_open_devtools"
        | "tab_set_zoom"
        | "tab_clear_data"
        | "tab_set_color_scheme"
        | "tab_set_device_metrics"
        | "open_external" => json(()),
        other => panic!("fixture command `{other}` has no Rust response builder"),
    }
}

#[test]
fn fixture_and_rust_commands_cover_each_other() {
    let fixture = fixture();
    let mut in_fixture: Vec<&str> = fixture["commands"]
        .as_object()
        .expect("commands object")
        .keys()
        .map(String::as_str)
        .collect();
    let mut in_rust: Vec<&str> = RUST_COMMAND_ARGS.iter().map(|(name, _)| *name).collect();
    in_fixture.sort_unstable();
    in_rust.sort_unstable();
    assert_eq!(
        in_fixture, in_rust,
        "contract fixture and Rust command list disagree"
    );
}

#[test]
fn every_fixture_request_matches_the_rust_command_arguments() {
    let fixture = fixture();
    for (command, args) in RUST_COMMAND_ARGS {
        let entry = &fixture["commands"][command];
        let empty = serde_json::Map::new();
        let request = match &entry["request"] {
            Value::Null => &empty,
            Value::Object(map) => map,
            other => panic!("{command}: request must be an object or null, got {other}"),
        };
        for (name, required) in *args {
            assert!(
                !required || request.contains_key(*name),
                "{command}: required argument `{name}` missing from the UI request"
            );
        }
        for key in request.keys() {
            let accepted = args.iter().any(|(name, _)| name == key);
            assert!(accepted, "{command}: Rust has no argument `{key}`");
        }
    }
}

#[test]
fn typed_request_arguments_deserialise_into_the_rust_types() {
    let fixture = fixture();
    let commands = &fixture["commands"];
    for (command, field) in [
        ("preview_open", "bounds"),
        ("preview_set_bounds", "bounds"),
        ("tab_set_bounds", "bounds"),
    ] {
        let bounds: PreviewBounds =
            serde_json::from_value(commands[command]["request"][field].clone())
                .unwrap_or_else(|error| panic!("{command}.{field}: {error}"));
        assert_eq!(
            (bounds.x, bounds.y, bounds.width, bounds.height),
            (0.0, 40.0, 800.0, 600.0)
        );
    }
    let opts: TabFindOpts =
        serde_json::from_value(commands["tab_find"]["request"]["opts"].clone()).expect("find opts");
    assert_eq!((opts.match_case, opts.backwards), (Some(true), Some(false)));
    let factor: f64 = serde_json::from_value(commands["tab_set_zoom"]["request"]["factor"].clone())
        .expect("zoom factor");
    assert_eq!(factor, 1.25);
    let metrics: Option<PreviewDeviceMetrics> =
        serde_json::from_value(commands["tab_set_device_metrics"]["request"]["metrics"].clone())
            .expect("device metrics");
    assert!(metrics.is_some());
}

#[test]
fn every_fixture_response_equals_the_real_rust_serialisation() {
    let fixture = fixture();
    for (command, entry) in fixture["commands"].as_object().expect("commands object") {
        assert_eq!(
            rust_response(command),
            entry["response"],
            "{command}: Rust serialisation differs from the contract fixture"
        );
    }
}

fn event_kind(name: &str) -> PreviewEventKind {
    [
        PreviewEventKind::Started,
        PreviewEventKind::Committed,
        PreviewEventKind::Completed,
        PreviewEventKind::Failed,
        PreviewEventKind::UrlChanged,
        PreviewEventKind::TitleChanged,
        PreviewEventKind::FaviconChanged,
        PreviewEventKind::HistoryChanged,
        PreviewEventKind::TabOpened,
        PreviewEventKind::TabClosed,
        PreviewEventKind::ProcessFailed,
    ]
    .into_iter()
    .find(|kind| json(kind) == Value::String(name.to_string()))
    .unwrap_or_else(|| panic!("unknown preview tab event kind `{name}`"))
}

fn text(sample: &Value, key: &str) -> Option<String> {
    sample.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn flag(sample: &Value, key: &str) -> Option<bool> {
    sample.get(key).and_then(Value::as_bool)
}

#[test]
fn every_tab_event_sample_equals_the_emitted_rust_payload() {
    let fixture = fixture();
    let samples = fixture["events"]["preview-tab-event"]["samples"]
        .as_array()
        .expect("tab event samples");
    for sample in samples {
        let kind_name = sample["kind"].as_str().expect("event kind");
        let tab = (kind_name == "tab_opened").then(|| {
            let mut registry = TabRegistry::new();
            let snapshot = json(
                tab_open_snapshot_with_builder(
                    &mut registry,
                    "https://example.test/popup",
                    TAB_CAP,
                    |_, _| Ok(()),
                )
                .expect("popup tab opens"),
            );
            assert_eq!(snapshot, sample["tab"], "tab_opened snapshot differs");
            snapshot
        });
        let sink = Arc::new(RecordingEventSink::default());
        let state = TabEventState::new(sink.clone());
        let fields = TabEventFields {
            navigation_generation: sample["navigationGeneration"].as_u64(),
            url: text(sample, "url"),
            title: text(sample, "title"),
            favicon_url: text(sample, "faviconUrl"),
            can_go_back: flag(sample, "canGoBack"),
            can_go_forward: flag(sample, "canGoForward"),
            error_code: text(sample, "errorCode"),
            tab,
            opener_tab_id: text(sample, "openerTabId"),
            failure_kind: sample["failureKind"].as_i64().map(|v| v as i32),
        };
        let tab_id = sample["tabId"].as_str().expect("event tab id");
        emit_tab_event(&state, tab_id, event_kind(kind_name), fields)
            .unwrap_or_else(|| panic!("{kind_name}: event was not emitted"));
        let emissions = sink.emissions();
        assert_eq!(emissions.len(), 1, "{kind_name}: one emission expected");
        let (target, channel, payload) = &emissions[0];
        assert_eq!((*target, *channel), ("main", "preview-tab-event"));
        assert_eq!(&json(payload), sample, "{kind_name}: payload differs");
    }
}

#[test]
fn every_key_relay_sample_round_trips_through_the_rust_payload() {
    let fixture = fixture();
    for sample in fixture["events"]["preview-key-relay"]["samples"]
        .as_array()
        .expect("key relay samples")
    {
        let payload: KeyRelayPayload =
            serde_json::from_value(sample.clone()).expect("key relay sample deserialises");
        assert_eq!(&json(payload), sample);
    }
}

#[test]
fn tab_open_without_a_url_opens_the_blank_tab_target() {
    assert_eq!(BLANK_TAB_URL, "https://duckduckgo.com/");
    assert_eq!(tab_open_url(None), BLANK_TAB_URL);
    assert_eq!(
        tab_open_url(Some("https://example.test/".to_string())),
        "https://example.test/"
    );
    assert_eq!(blank_tab_snapshot()["url"], BLANK_TAB_URL);
}

/// Records which navigation calls the command makes and answers can-go from its own state.
struct RecordingHistoryPort {
    can_go: (bool, bool),
    calls: RefCell<Vec<&'static str>>,
}

impl RecordingHistoryPort {
    fn new(back: bool, forward: bool) -> Self {
        Self {
            can_go: (back, forward),
            calls: RefCell::new(Vec::new()),
        }
    }

    fn calls(&self) -> Vec<&'static str> {
        self.calls.borrow().clone()
    }

    fn unsupported<T>(&self) -> Result<T, String> {
        Err("unsupported".to_string())
    }
}

impl PreviewComPort for RecordingHistoryPort {
    fn can_go_back(&self) -> bool {
        self.calls.borrow_mut().push("can_go_back");
        self.can_go.0
    }
    fn can_go_forward(&self) -> bool {
        self.calls.borrow_mut().push("can_go_forward");
        self.can_go.1
    }
    fn go_back(&self) -> Result<(), String> {
        self.calls.borrow_mut().push("go_back");
        Ok(())
    }
    fn go_forward(&self) -> Result<(), String> {
        self.calls.borrow_mut().push("go_forward");
        Ok(())
    }
    fn reload(&self) -> Result<(), String> {
        self.calls.borrow_mut().push("reload");
        Ok(())
    }
    fn stop(&self) -> Result<(), String> {
        self.calls.borrow_mut().push("stop");
        Ok(())
    }
    fn favicon(&self) -> Result<String, String> {
        self.unsupported()
    }
    fn find(&self, _text: &str) -> Result<String, String> {
        self.unsupported()
    }
    fn clear_data(&self) -> Result<(), String> {
        self.unsupported()
    }
    fn set_theme(&self, _theme: &str) -> Result<(), String> {
        self.unsupported()
    }
    fn set_zoom(&self, _factor: f64) -> Result<(), String> {
        self.unsupported()
    }
    fn new_window_requested(&self, _url: &str) -> Result<String, String> {
        self.unsupported()
    }
    fn permission(&self, _kind: PermissionKind) -> Result<String, String> {
        self.unsupported()
    }
    fn subscribe_events(&self) -> Result<(), String> {
        self.unsupported()
    }
}

fn two_tabs() -> (TabRegistry, String, String) {
    let mut registry = TabRegistry::new();
    let inactive = tab_open(&mut registry, "https://example.test/", TAB_CAP).expect("first tab");
    let active = tab_open(&mut registry, "https://example.test/docs", TAB_CAP).expect("active tab");
    (registry, inactive, active)
}

fn active_tab() -> (TabRegistry, String) {
    let (registry, _, active) = two_tabs();
    (registry, active)
}

/// The `tab_reload` / `tab_stop` command path: resolve the optional id, then
/// hand it to the active-only navigation core.
fn page_command(
    registry: &TabRegistry,
    requested: Option<&str>,
    action: PageAction,
    port: &RecordingHistoryPort,
) -> Result<(), String> {
    let target = resolve_requested_tab(registry, requested.map(str::to_string))?;
    tab_page_action(registry, &target, action, port)
}

#[test]
fn reload_and_stop_with_the_active_tab_id_reach_its_port() {
    let (registry, _, active) = two_tabs();
    for (action, call) in [(PageAction::Reload, "reload"), (PageAction::Stop, "stop")] {
        let port = RecordingHistoryPort::new(false, false);
        page_command(&registry, Some(&active), action, &port).expect("active id succeeds");
        assert_eq!(port.calls(), [call]);
    }
    assert_eq!(
        hard_reload_target(&registry, Some(active.clone())),
        Ok(active)
    );
}

#[test]
fn reload_and_stop_without_an_id_act_on_the_active_tab() {
    let (registry, _, active) = two_tabs();
    for (action, call) in [(PageAction::Reload, "reload"), (PageAction::Stop, "stop")] {
        let port = RecordingHistoryPort::new(false, false);
        page_command(&registry, None, action, &port).expect("absent id targets the active tab");
        assert_eq!(port.calls(), [call]);
    }
    assert_eq!(resolve_requested_tab(&registry, None), Ok(active.clone()));
    assert_eq!(hard_reload_target(&registry, None), Ok(active));
}

#[test]
fn reload_and_stop_reject_an_id_that_is_not_the_active_tab_without_touching_the_port() {
    let (registry, inactive, _) = two_tabs();
    for id in [inactive.as_str(), "preview-99"] {
        for action in [PageAction::Reload, PageAction::Stop] {
            let port = RecordingHistoryPort::new(true, true);
            assert_eq!(
                page_command(&registry, Some(id), action, &port),
                Err("unknown_target".to_string())
            );
            assert!(port.calls().is_empty(), "{id}: port must not be touched");
        }
        assert_eq!(
            hard_reload_target(&registry, Some(id.to_string())),
            Err("unknown_target".to_string())
        );
    }
}

#[test]
fn reload_and_stop_reject_a_malformed_id_as_forbidden_target() {
    let (registry, _, _) = two_tabs();
    for id in ["main", "preview-", "preview-x", ""] {
        for action in [PageAction::Reload, PageAction::Stop] {
            let port = RecordingHistoryPort::new(true, true);
            assert_eq!(
                page_command(&registry, Some(id), action, &port),
                Err("forbidden_target".to_string())
            );
            assert!(port.calls().is_empty(), "{id}: port must not be touched");
        }
        assert_eq!(
            hard_reload_target(&registry, Some(id.to_string())),
            Err("forbidden_target".to_string())
        );
    }
}

#[test]
fn page_actions_without_an_active_tab_fail_with_unknown_target() {
    let registry = TabRegistry::new();
    let port = RecordingHistoryPort::new(true, true);
    assert_eq!(
        page_command(&registry, None, PageAction::Reload, &port),
        Err("unknown_target".to_string())
    );
    assert!(port.calls().is_empty());
    assert_eq!(
        hard_reload_target(&registry, None),
        Err("unknown_target".to_string())
    );
}

#[test]
fn history_moves_read_can_go_from_the_tab_port_and_then_navigate() {
    let (registry, tab_id) = active_tab();

    let back = RecordingHistoryPort::new(true, false);
    tab_history_move(&registry, &tab_id, HistoryDirection::Back, &back).expect("back succeeds");
    assert_eq!(back.calls(), ["can_go_back", "go_back"]);

    let forward = RecordingHistoryPort::new(false, true);
    tab_history_move(&registry, &tab_id, HistoryDirection::Forward, &forward)
        .expect("forward succeeds");
    assert_eq!(forward.calls(), ["can_go_forward", "go_forward"]);
}

#[test]
fn impossible_history_moves_fail_with_a_code_only_error_and_do_not_navigate() {
    let (registry, tab_id) = active_tab();

    let back = RecordingHistoryPort::new(false, true);
    assert_eq!(
        tab_history_move(&registry, &tab_id, HistoryDirection::Back, &back),
        Err("operation_failed".to_string())
    );
    assert_eq!(back.calls(), ["can_go_back"]);

    let forward = RecordingHistoryPort::new(true, false);
    assert_eq!(
        tab_history_move(&registry, &tab_id, HistoryDirection::Forward, &forward),
        Err("operation_failed".to_string())
    );
    assert_eq!(forward.calls(), ["can_go_forward"]);
}
