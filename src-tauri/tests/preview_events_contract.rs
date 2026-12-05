//! S11.3 (RED contract): per-tab event DTOs, code-only errors and generation tagging.

use usagii_lib::preview_events::{
    filter_stale_generation, next_generation, PreviewEvent, PreviewEventKind,
};

#[test]
fn event_dtos_cover_all_required_kinds_and_carry_tab_and_generation() {
    let kinds = [
        PreviewEventKind::Started,
        PreviewEventKind::Committed,
        PreviewEventKind::Completed,
        PreviewEventKind::Failed,
        PreviewEventKind::UrlChanged,
        PreviewEventKind::TitleChanged,
        PreviewEventKind::FaviconChanged,
        PreviewEventKind::HistoryChanged,
    ];
    for kind in kinds {
        let event = PreviewEvent {
            tab_id: "preview-0".to_string(),
            generation: 7,
            kind,
            url: None,
            title: None,
            favicon_url: None,
            can_go_back: Some(false),
            can_go_forward: Some(true),
            error_code: None,
        };
        assert_eq!(event.tab_id, "preview-0");
        assert_eq!(event.generation, 7);
        assert!(!event.to_json().contains("secret"));
    }
}

#[test]
fn code_only_error_is_preserved_but_raw_url_is_never_emitted() {
    let event = PreviewEvent::failed("preview-1", 3, "forbidden_target");
    let json = event.to_json();
    assert!(json.contains("forbidden_target"));
    assert!(json.contains("\"generation\":3"));
    assert!(!json.contains("C:\\Users\\secret"));
    assert_eq!(event.error_code.as_deref(), Some("forbidden_target"));
}

#[test]
fn generation_allocator_is_monotonic_per_tab_and_stale_events_are_filtered() {
    let g1 = next_generation("preview-0");
    let g2 = next_generation("preview-0");
    let other = next_generation("preview-1");
    assert!(g2 > g1);
    assert_eq!(other, 1); // independent per tab

    let events = vec![
        PreviewEvent::started("preview-0", g1),
        PreviewEvent::started("preview-0", g2),
        PreviewEvent::started("preview-1", other),
    ];
    let fresh = filter_stale_generation(&events, "preview-0", g2);
    assert_eq!(fresh.len(), 1);
    assert_eq!(fresh[0].generation, g2);
    assert_eq!(fresh[0].tab_id, "preview-0");
}
