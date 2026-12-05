use std::sync::Arc;
use tauri::webview::PageLoadEvent;
use usagii_lib::{
    preview_events::{RecordingEventSink, TabEventState},
    preview_tabs::{tab_event_hook, TabHookEvent},
};

#[test]
fn tab_hooks_emit_started_finished_and_title_to_main() {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let hook = tab_event_hook(&state);
    let label = "preview-7";

    hook(label, TabHookEvent::PageLoad(PageLoadEvent::Started));
    hook(label, TabHookEvent::PageLoad(PageLoadEvent::Finished));
    hook(label, TabHookEvent::TitleChanged("Example page"));

    let events = sink.emissions();
    assert_eq!(events.len(), 3);
    let payloads: Vec<_> = events
        .iter()
        .map(|(target, channel, payload)| {
            assert_eq!(*target, "main");
            assert_eq!(*channel, "preview-tab-event");
            serde_json::to_value(payload).unwrap()
        })
        .collect();
    let generation = payloads[0]["navigationGeneration"].as_u64().unwrap();
    assert!(generation > 0);
    assert_eq!(
        payloads,
        [
            serde_json::json!({
                "tabId": label, "navigationGeneration": generation, "kind": "started"
            }),
            serde_json::json!({
                "tabId": label, "navigationGeneration": generation, "kind": "completed"
            }),
            serde_json::json!({
                "tabId": label, "navigationGeneration": generation, "kind": "title_changed",
                "title": "Example page"
            }),
        ],
    );
}
