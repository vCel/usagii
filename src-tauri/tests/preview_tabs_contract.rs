//! S11.1 (RED contract): per-tab webview manager label rules and pure registry state.
//! Uses only source-side types; no WebView2 or Tauri runtime is required.

use usagii_lib::preview::assert_capability_excludes_preview;
use usagii_lib::preview_tabs::{is_preview_tab_label, TabRegistry, TabState, MAX_PREVIEW_TABS};

#[test]
fn labels_preview_0_through_7_are_valid_and_bounded() {
    for n in 0..8 {
        let label = format!("preview-{n}");
        assert!(is_preview_tab_label(&label));
        assert!(label.len() <= 64);
    }
    assert!(is_preview_tab_label("preview-0"));
    assert!(is_preview_tab_label("preview-99"));
    for bad in [
        "preview",
        "preview.",
        "preview.1",
        "preview 1",
        "preview-1/child",
        "main",
        "*",
        "",
    ] {
        assert!(!is_preview_tab_label(bad), "must reject label {bad:?}");
    }
}

#[test]
fn capability_guard_rejects_exact_preview_and_wildcard() {
    assert!(
        assert_capability_excludes_preview(r#"{"windows":[],"webviews":["main","preview"]}"#)
            .is_err()
    );
    assert!(
        assert_capability_excludes_preview(r#"{"windows":[],"webviews":["main","*"]}"#).is_err()
    );
    assert!(
        assert_capability_excludes_preview(r#"{"windows":["preview"],"webviews":["main"]}"#)
            .is_err()
    );
    assert!(assert_capability_excludes_preview(r#"{"windows":[],"webviews":["main"]}"#).is_ok());
}

#[test]
fn registry_tracks_order_active_hide_close_and_bounds_without_webview2() {
    let mut registry = TabRegistry::new();
    let mut labels = Vec::new();
    for _ in 0..8 {
        let label = registry.open("https://example.com/").expect("open tab");
        labels.push(label);
    }
    assert_eq!(registry.len(), 8);
    assert_eq!(registry.order(), labels.as_slice());
    // Opening a tab makes it active; the first tab is no longer active after 8 opens.
    assert_eq!(registry.active(), Some(labels[7].as_str()));

    // hide != close: hiding an inactive tab keeps it in the order and leaves it non-active.
    registry.hide(&labels[3]).expect("hide tab");
    assert_eq!(registry.get(&labels[3]).unwrap().state, TabState::Hidden);
    assert_eq!(registry.len(), 8);
    registry.show(&labels[3]).expect("show tab");
    assert_eq!(registry.get(&labels[3]).unwrap().state, TabState::Visible);

    // switch changes active id without destroying tabs.
    registry.switch(&labels[5]).expect("switch tab");
    assert_eq!(registry.active(), Some(labels[5].as_str()));
    assert_eq!(registry.len(), 8);

    // set_bounds clamps to >= 1 and rejects unknown labels by code.
    registry
        .set_bounds(&labels[5], -1.0, -2.0, 0.0, 0.0)
        .expect("bounds clamp");
    let bounds = registry.get(&labels[5]).unwrap().bounds;
    assert_eq!(bounds, (1.0, 1.0, 1.0, 1.0));
    assert_eq!(
        registry.set_bounds("preview-99", 0.0, 0.0, 10.0, 10.0),
        Err("unknown_target".to_string())
    );

    // close destroys and releases the label for reuse.
    let closed = registry.close(&labels[2]).expect("close tab");
    assert_eq!(closed, labels[2]);
    assert_eq!(registry.len(), 7);
    assert!(registry.get(&labels[2]).is_none());
    assert_eq!(
        registry.close(&labels[2]),
        Err("unknown_target".to_string())
    );
}

#[test]
fn registry_enforces_max_tabs_and_rejects_duplicate_labels() {
    let mut registry = TabRegistry::new();
    for _ in 0..MAX_PREVIEW_TABS {
        registry.open("https://example.com/").expect("open tab");
    }
    assert_eq!(
        registry.open("https://example.com/"),
        Err("too_many_tabs".to_string())
    );
    let mut registry = TabRegistry::new();
    let label = registry.open("https://example.com/").expect("open");
    assert_eq!(
        registry.insert_duplicate(&label),
        Err("already_exists".to_string())
    );
}
