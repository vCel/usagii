use serde_json::{to_value, Value};
use std::cell::RefCell;
use std::sync::Arc;
use usagii_lib::preview_com::{route_com_new_window, NewWindowRequest};
use usagii_lib::preview_events::{
    emit_tab_event, PreviewEventKind, RecordingEventSink, TabEventFields, TabEventState,
};
use usagii_lib::preview_tabs::{tab_close_native, tab_open, tab_open_from_page, TabRegistry};

#[derive(Default)]
struct Request {
    handled: bool,
    completed: bool,
}

impl NewWindowRequest for Request {
    fn set_handled(&mut self) {
        self.handled = true;
    }

    fn complete_deferral(&mut self) {
        self.completed = true;
    }
}

fn recording() -> (Arc<RecordingEventSink>, TabEventState) {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    (sink, state)
}

fn keys(payload: &Value) -> Vec<String> {
    let mut keys: Vec<String> = payload
        .as_object()
        .expect("payload object")
        .keys()
        .cloned()
        .collect();
    keys.sort();
    keys
}

fn open_from_com(
    registry: &RefCell<TabRegistry>,
    state: &TabEventState,
    built: &RefCell<Vec<String>>,
    url: &str,
    noopener: bool,
) -> Result<String, String> {
    let mut request = Request::default();
    let open = |opener: Option<&str>, target: &str| {
        tab_open_from_page(
            &mut registry.borrow_mut(),
            opener,
            target,
            8,
            |label, _| {
                built.borrow_mut().push(label.to_owned());
                Ok(())
            },
            Some(state),
        )
    };
    let result = route_com_new_window("preview-0", url, noopener, &mut request, &open);
    assert!(request.handled && request.completed);
    result
}

#[test]
fn a_com_new_window_emits_exactly_one_tab_opened_to_main_with_label_and_opener() {
    let (sink, state) = recording();
    let registry = RefCell::new(TabRegistry::new());
    tab_open(&mut registry.borrow_mut(), "https://example.com/", 8).expect("source tab");
    let built = RefCell::new(Vec::new());

    let label = open_from_com(
        &registry,
        &state,
        &built,
        "https://example.com/popup",
        false,
    )
    .expect("child tab");

    assert_eq!(built.borrow().as_slice(), std::slice::from_ref(&label));
    let emissions = sink.emissions();
    assert_eq!(emissions.len(), 1);
    let (target, channel, payload) = &emissions[0];
    assert_eq!(*target, "main");
    assert_eq!(*channel, "preview-tab-event");
    let payload = to_value(payload).expect("serialize");
    assert_eq!(
        keys(&payload),
        [
            "kind",
            "navigationGeneration",
            "openerTabId",
            "tab",
            "tabId"
        ]
    );
    assert_eq!(payload["kind"], "tab_opened");
    assert_eq!(payload["tabId"], label.as_str());
    assert_eq!(payload["openerTabId"], "preview-0");
    assert!(payload["navigationGeneration"].is_u64());
    assert_eq!(payload["tab"]["tabId"], label.as_str());
    assert_eq!(payload["tab"]["label"], label.as_str());
    assert_eq!(payload["tab"]["url"], "https://example.com/popup");
}

#[test]
fn a_noopener_request_omits_the_opener_and_a_refused_request_emits_nothing() {
    let (sink, state) = recording();
    let registry = RefCell::new(TabRegistry::new());
    let built = RefCell::new(Vec::new());

    let label =
        open_from_com(&registry, &state, &built, "https://example.com/a", true).expect("child tab");
    let refused = open_from_com(&registry, &state, &built, "file:///C:/secret", false);

    assert!(refused.is_err());
    let emissions = sink.emissions();
    assert_eq!(emissions.len(), 1);
    let payload = to_value(&emissions[0].2).expect("serialize");
    assert_eq!(payload["tabId"], label.as_str());
    assert!(payload.get("openerTabId").is_none());
}

#[test]
fn a_native_close_emits_tab_closed_with_only_the_tab_id() {
    let (sink, state) = recording();
    let mut registry = TabRegistry::new();
    let label = tab_open(&mut registry, "https://example.com/", 8).expect("tab");

    tab_close_native(&mut registry, &label, Some(&state)).expect("close");
    assert!(tab_close_native(&mut registry, &label, Some(&state)).is_err());
    assert!(tab_close_native(&mut registry, "main", Some(&state)).is_err());

    let emissions = sink.emissions();
    assert_eq!(emissions.len(), 1);
    let (target, channel, payload) = &emissions[0];
    assert_eq!((*target, *channel), ("main", "preview-tab-event"));
    let payload = to_value(payload).expect("serialize");
    assert_eq!(keys(&payload), ["kind", "navigationGeneration", "tabId"]);
    assert_eq!(payload["kind"], "tab_closed");
    assert_eq!(payload["tabId"], label.as_str());
}

#[test]
fn a_tab_opened_event_requires_a_snapshot() {
    let (sink, state) = recording();
    let event = emit_tab_event(
        &state,
        "preview-4",
        PreviewEventKind::TabOpened,
        TabEventFields::default(),
    );
    assert_eq!(event, None);
    assert!(sink.emissions().is_empty());
}
