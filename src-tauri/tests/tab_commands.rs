//! S11.9 command core contract (`usagii_lib::preview_tabs`). Tauri wrappers
//! authenticate the caller; a callback lets the core request rebinds without WebView2.
//!
//! ```text
//! tab_open(&mut TabRegistry, url: &str, max_tabs: usize) -> Result<String, String>
//! tab_close(&mut TabRegistry, tab_id: &str) -> Result<(), String>
//! tab_switch(&mut TabRegistry, tab_id: &str, rebind: &mut dyn FnMut(&str, &str)) -> Result<(), String>
//! tab_bounds(&mut TabRegistry, tab_id: &str, bounds: (f64, f64, f64, f64)) -> Result<(), String>
//! tab_visibility(&mut TabRegistry, tab_id: &str, visible: bool) -> Result<(), String>
//! ```
//!
//! `rebind` receives the active tab id and a fresh attach nonce. Errors are exact
//! codes: `forbidden_target` for malformed ids, `unknown_target` for unregistered
//! ids, and `too_many_tabs` at the configured cap. The test default cap is 16.

use usagii_lib::preview_tabs::{
    is_preview_tab_label, tab_bounds, tab_close, tab_open, tab_switch, tab_visibility, TabRegistry,
};

const TEST_TAB_CAP: usize = 16;
const TEST_URL: &str = "https://example.com/";

#[test]
fn open_returns_a_registered_preview_label() {
    let mut registry = TabRegistry::new();
    let id = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open tab");

    assert!(is_preview_tab_label(&id));
    assert!(registry.get(&id).is_some());
}

#[test]
fn close_releases_the_label_for_reuse() {
    let mut registry = TabRegistry::new();
    let released = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open tab");
    let retained = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open another tab");

    tab_close(&mut registry, &released).expect("close tab");
    assert!(registry.get(&released).is_none());
    assert!(registry.get(&retained).is_some());
    assert_eq!(
        tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open replacement tab"),
        released
    );
}

#[test]
fn switch_changes_active_target_and_requests_a_fresh_broker_nonce() {
    let mut registry = TabRegistry::new();
    let first = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open first tab");
    let second = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open second tab");
    assert_eq!(registry.active(), Some(second.as_str()));

    let mut rebinds = Vec::new();
    for (index, id) in [first.as_str(), second.as_str(), first.as_str()]
        .into_iter()
        .enumerate()
    {
        tab_switch(&mut registry, id, &mut |target, nonce| {
            rebinds.push((target.to_owned(), nonce.to_owned()));
        })
        .expect("switch tab");

        assert_eq!(registry.active(), Some(id));
        assert_eq!(rebinds.len(), index + 1);
        let (target, nonce) = &rebinds[index];
        assert_eq!(target.as_str(), id);
        assert!(!nonce.is_empty());
        assert!(rebinds[..index]
            .iter()
            .all(|(_, previous)| previous != nonce));
    }
}

#[test]
fn bounds_and_visibility_reject_invalid_ids_by_code() {
    let mut registry = TabRegistry::new();
    let closed = tab_open(&mut registry, TEST_URL, TEST_TAB_CAP).expect("open tab");
    tab_close(&mut registry, &closed).expect("close tab");

    for (id, code) in [
        ("main", "forbidden_target"),
        ("preview.bad", "forbidden_target"),
        (closed.as_str(), "unknown_target"),
    ] {
        assert_eq!(
            tab_bounds(&mut registry, id, (1.0, 1.0, 320.0, 200.0)),
            Err(code.to_owned())
        );
        assert_eq!(
            tab_visibility(&mut registry, id, false),
            Err(code.to_owned())
        );
    }
}

#[test]
fn open_enforces_the_configured_tab_cap() {
    for cap in [2, TEST_TAB_CAP] {
        let mut registry = TabRegistry::new();
        for _ in 0..cap {
            tab_open(&mut registry, TEST_URL, cap).expect("open tab below cap");
        }

        assert_eq!(
            tab_open(&mut registry, TEST_URL, cap),
            Err("too_many_tabs".to_owned())
        );
        assert_eq!(registry.len(), cap);
    }
}
