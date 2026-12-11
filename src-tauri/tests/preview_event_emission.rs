use serde_json::{json, to_value};
use std::sync::Arc;
use usagii_lib::preview_events::{
    emit_tab_event, PreviewEventKind, RecordingEventSink, TabEventFields, TabEventState,
};

#[test]
fn routes_strict_schema_payloads_only_to_main() {
    use PreviewEventKind::*;

    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let tab = "preview-10";
    let url = "https://example.com/";
    let cases = [
        (
            Started,
            TabEventFields::default(),
            json!({"kind": "started"}),
        ),
        (
            Committed,
            TabEventFields {
                url: Some(url.into()),
                ..Default::default()
            },
            json!({"kind": "committed", "url": url}),
        ),
        (
            Completed,
            TabEventFields::default(),
            json!({"kind": "completed"}),
        ),
        (
            Failed,
            TabEventFields {
                error_code: Some("forbidden_target".into()),
                ..Default::default()
            },
            json!({"kind": "failed", "errorCode": "forbidden_target"}),
        ),
        (
            Failed,
            TabEventFields {
                error_code: Some(r"failed opening C:\Users\secret".into()),
                ..Default::default()
            },
            json!({"kind": "failed", "errorCode": "operation_failed"}),
        ),
        (
            ProcessFailed,
            TabEventFields {
                failure_kind: Some(0),
                ..Default::default()
            },
            json!({"kind": "process_failed", "failureKind": 0}),
        ),
        (
            ProcessFailed,
            TabEventFields {
                failure_kind: Some(2),
                ..Default::default()
            },
            json!({"kind": "process_failed", "failureKind": 2}),
        ),
        (
            UrlChanged,
            TabEventFields {
                url: Some(url.into()),
                ..Default::default()
            },
            json!({"kind": "url_changed", "url": url}),
        ),
        (
            TitleChanged,
            TabEventFields {
                title: Some("Example".into()),
                ..Default::default()
            },
            json!({"kind": "title_changed", "title": "Example"}),
        ),
        (
            FaviconChanged,
            TabEventFields {
                favicon_url: Some(format!("{url}favicon.ico")),
                ..Default::default()
            },
            json!({"kind": "favicon_changed", "faviconUrl": format!("{url}favicon.ico")}),
        ),
        (
            FaviconChanged,
            TabEventFields::default(),
            json!({"kind": "favicon_changed", "faviconUrl": null}),
        ),
        (
            HistoryChanged,
            TabEventFields {
                can_go_back: Some(true),
                can_go_forward: Some(false),
                ..Default::default()
            },
            json!({"kind": "history_changed", "canGoBack": true, "canGoForward": false}),
        ),
    ];

    let expected: Vec<_> = cases
        .into_iter()
        .map(|(kind, fields, mut payload)| {
            assert_eq!(emit_tab_event(&state, tab, kind, fields), Some(1));
            payload["tabId"] = json!(tab);
            payload["navigationGeneration"] = json!(1);
            payload
        })
        .collect();

    let emissions = sink.emissions();
    assert_eq!(emissions.len(), expected.len());
    for ((target, channel, payload), expected) in emissions.into_iter().zip(expected) {
        assert_eq!(target, "main");
        assert_eq!(channel, "preview-tab-event");
        assert_eq!(to_value(payload).unwrap(), expected);
    }
}

#[test]
fn generations_advance_per_tab_and_late_events_keep_their_original_generation() {
    use PreviewEventKind::{Completed, Started};

    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let first = "preview-20";
    let other = "preview-21";
    let g1 = emit_tab_event(&state, first, Started, Default::default()).unwrap();
    let other_g1 = emit_tab_event(&state, other, Started, Default::default()).unwrap();
    let g2 = emit_tab_event(&state, first, Started, Default::default()).unwrap();
    assert_eq!((g1, other_g1, g2), (1, 1, 2));
    assert_eq!(
        emit_tab_event(
            &state,
            first,
            Completed,
            TabEventFields {
                navigation_generation: Some(g1),
                ..Default::default()
            },
        ),
        Some(g1)
    );
    assert_eq!(
        emit_tab_event(&state, first, Completed, Default::default()),
        Some(g2)
    );

    let emitted: Vec<_> = sink
        .emissions()
        .into_iter()
        .map(|(_, _, payload)| {
            let json = to_value(payload).unwrap();
            (json["tabId"].clone(), json["navigationGeneration"].clone())
        })
        .collect();
    assert_eq!(
        emitted,
        vec![
            (json!(first), json!(g1)),
            (json!(other), json!(other_g1)),
            (json!(first), json!(g2)),
            (json!(first), json!(g1)),
            (json!(first), json!(g2)),
        ]
    );
}
