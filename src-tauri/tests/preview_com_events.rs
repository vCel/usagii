use serde_json::{json, to_value, Value};
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::sync::Arc;
use usagii_lib::preview_com::{
    browsing_data_kinds_mask, clear_data, route_com_new_window, ComEventMapper, DataKind,
    DataProfile, FakePreviewCom, NewTabOpener, NewWindowRequest, PreviewComPort, RawComEvent,
};
use usagii_lib::preview_events::{RecordingEventSink, TabEventState};

fn setup() -> (Arc<RecordingEventSink>, TabEventState) {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    (sink, state)
}

fn payloads(sink: &RecordingEventSink) -> Vec<Value> {
    sink.emissions()
        .into_iter()
        .map(|(target, channel, payload)| {
            assert_eq!(target, "main");
            assert_eq!(channel, "preview-tab-event");
            to_value(payload).unwrap()
        })
        .collect()
}

#[test]
fn navigation_events_map_to_sink_with_shared_generation() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("preview-701");
    port.push_event(RawComEvent::NavigationStarting);
    port.push_event(RawComEvent::SourceChanged {
        url: "https://example.com/a".to_string(),
    });
    port.push_event(RawComEvent::NavigationCompleted {
        is_success: true,
        web_error_status: 0,
    });
    let generations = port.pump_events(&mapper, &state);
    let generation = generations[0].expect("started emitted");
    assert!(generations.iter().all(|g| *g == Some(generation)));
    assert_eq!(
        payloads(&sink),
        vec![
            json!({"tabId": "preview-701", "navigationGeneration": generation, "kind": "started"}),
            json!({"tabId": "preview-701", "navigationGeneration": generation, "kind": "url_changed", "url": "https://example.com/a"}),
            json!({"tabId": "preview-701", "navigationGeneration": generation, "kind": "completed"}),
        ]
    );
}

#[test]
fn failed_navigation_carries_only_an_allowlisted_code() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("preview-702");
    port.push_event(RawComEvent::NavigationStarting);
    port.push_event(RawComEvent::NavigationCompleted {
        is_success: false,
        web_error_status: 9,
    });
    port.pump_events(&mapper, &state);
    let events = payloads(&sink);
    assert_eq!(events[1]["kind"], "failed");
    assert_eq!(
        events[1]["navigationGeneration"],
        events[0]["navigationGeneration"]
    );
    let code = events[1]["errorCode"].as_str().unwrap();
    assert!(["operation_failed", "forbidden_target", "unsupported"].contains(&code));
    assert_eq!(events[1].as_object().unwrap().len(), 4);
}

#[test]
fn disallowed_source_url_is_not_emitted() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("preview-703");
    port.push_event(RawComEvent::SourceChanged {
        url: "file:///C:/secret.txt".to_string(),
    });
    assert_eq!(port.pump_events(&mapper, &state), vec![None]);
    assert!(sink.emissions().is_empty());
}

#[test]
fn title_changes_are_deduped() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("preview-704");
    for title in ["Home", "Home", "Docs"] {
        port.push_event(RawComEvent::DocumentTitleChanged {
            title: title.to_string(),
        });
    }
    port.pump_events(&mapper, &state);
    let titles: Vec<Value> = payloads(&sink)
        .into_iter()
        .map(|event| {
            assert_eq!(event["kind"], "title_changed");
            event["title"].clone()
        })
        .collect();
    assert_eq!(titles, vec![json!("Home"), json!("Docs")]);
}

#[test]
fn favicon_changes_carry_url_or_null() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("preview-705");
    port.push_event(RawComEvent::FaviconChanged {
        favicon_url: Some("https://example.com/favicon.ico".to_string()),
    });
    port.push_event(RawComEvent::FaviconChanged { favicon_url: None });
    port.push_event(RawComEvent::FaviconChanged {
        favicon_url: Some("javascript:alert(1)".to_string()),
    });
    port.pump_events(&mapper, &state);
    let events = payloads(&sink);
    assert!(events.iter().all(|e| e["kind"] == "favicon_changed"));
    assert_eq!(events[0]["faviconUrl"], "https://example.com/favicon.ico");
    assert_eq!(events[1]["faviconUrl"], Value::Null);
    assert_eq!(events[2]["faviconUrl"], Value::Null);
}

#[test]
fn history_changed_reads_can_go_flags_from_the_port() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    port.set_can_go(true, false);
    let mapper = ComEventMapper::new("preview-706");
    port.push_event(RawComEvent::HistoryChanged);
    port.pump_events(&mapper, &state);
    let events = payloads(&sink);
    assert_eq!(events[0]["kind"], "history_changed");
    assert_eq!(events[0]["canGoBack"], true);
    assert_eq!(events[0]["canGoForward"], false);
    assert!(port.calls().contains(&"can_go_back"));
    assert!(port.calls().contains(&"can_go_forward"));
}

#[test]
fn events_for_invalid_tab_labels_are_dropped() {
    let (sink, state) = setup();
    let port = FakePreviewCom::new();
    let mapper = ComEventMapper::new("main");
    port.push_event(RawComEvent::NavigationStarting);
    assert_eq!(port.pump_events(&mapper, &state), vec![None]);
    assert!(sink.emissions().is_empty());
}

#[derive(Default)]
struct FakeRequest {
    log: RefCell<Vec<&'static str>>,
}

impl NewWindowRequest for FakeRequest {
    fn set_handled(&mut self) {
        self.log.borrow_mut().push("handled");
    }
    fn complete_deferral(&mut self) {
        self.log.borrow_mut().push("complete");
    }
}

#[test]
fn new_window_opens_a_child_tab_through_the_injected_opener() {
    let port = FakePreviewCom::new();
    let mut request = FakeRequest::default();
    let log = RefCell::new(Vec::new());
    let opener = |source: Option<&str>, url: &str| {
        log.borrow_mut()
            .push((source.map(str::to_string), url.to_string()));
        port.create_child(source)
    };
    let label = route_com_new_window(
        "preview-1",
        "https://example.com/popup",
        false,
        &mut request,
        &opener,
    )
    .unwrap();
    assert_eq!(label, "preview-1");
    assert_eq!(request.log.borrow().as_slice(), ["handled", "complete"]);
    assert_eq!(
        log.borrow().as_slice(),
        [(
            Some("preview-1".to_string()),
            "https://example.com/popup".to_string()
        )]
    );
    assert_eq!(
        port.created_children(),
        vec![("preview-1".to_string(), Some("preview-1".to_string()))]
    );
    assert_eq!(port.os_windows_created(), 0);
}

#[test]
fn noopener_new_window_opens_a_fresh_tab_without_opener() {
    let port = FakePreviewCom::new();
    let mut request = FakeRequest::default();
    let opener = |source: Option<&str>, _url: &str| port.create_child(source);
    route_com_new_window(
        "preview-2",
        "https://example.com/",
        true,
        &mut request,
        &opener,
    )
    .unwrap();
    assert_eq!(port.created_children()[0].1, None);
    assert_eq!(request.log.borrow().as_slice(), ["handled", "complete"]);
    assert_eq!(port.os_windows_created(), 0);
}

#[test]
fn blocked_new_window_is_handled_without_opening_anything() {
    let mut request = FakeRequest::default();
    let called = RefCell::new(false);
    let opener = |_: Option<&str>, _: &str| {
        *called.borrow_mut() = true;
        Ok("preview-9".to_string())
    };
    let result = route_com_new_window("preview-3", "file:///C:/x", false, &mut request, &opener);
    assert_eq!(result, Err("forbidden_target".to_string()));
    assert!(!*called.borrow());
    assert_eq!(request.log.borrow().as_slice(), ["handled", "complete"]);
}

#[test]
fn opener_failure_still_suppresses_the_os_window() {
    let mut request = FakeRequest::default();
    let opener = |_: Option<&str>, _: &str| Err("too_many_tabs".to_string());
    let result = route_com_new_window(
        "preview-4",
        "https://example.com/",
        false,
        &mut request,
        &opener,
    );
    assert!(result.is_err());
    assert_eq!(request.log.borrow().as_slice(), ["handled", "complete"]);
}

#[test]
fn new_tab_opener_state_forwards_to_the_injected_callback() {
    let opener = NewTabOpener::new(|source: Option<&str>, url: &str| {
        Ok(format!("{}|{url}", source.unwrap_or("none")))
    });
    assert_eq!(
        opener.open(None, "https://example.com/"),
        Ok("none|https://example.com/".to_string())
    );
}

#[test]
fn clear_data_requests_cache_and_cookies() {
    let port = FakePreviewCom::new();
    clear_data(&port, "preview-1").unwrap();
    assert_eq!(
        port.clear_data_requests(),
        vec![(
            DataProfile::SharedPreview,
            BTreeSet::from([DataKind::Cache, DataKind::Cookies])
        )]
    );
    let mask = browsing_data_kinds_mask(&BTreeSet::from([DataKind::Cache, DataKind::Cookies]));
    assert_eq!(mask & 0x40, 0x40, "cookies");
    assert_eq!(mask & 0x100, 0x100, "disk cache");
    assert_eq!(
        mask & !(0x40 | 0x100 | 0x10),
        0,
        "nothing beyond cache and cookies"
    );
}

#[test]
fn subscribe_events_is_recorded_by_the_fake() {
    let port = FakePreviewCom::new();
    port.subscribe_events().unwrap();
    assert_eq!(port.calls(), vec!["subscribe_events"]);
}
