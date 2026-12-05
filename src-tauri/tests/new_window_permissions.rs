//! S11.12 RED contract for `usagii_lib::preview_com`.
//!
//! ```text
//! pub fn handle_new_window_requested(
//!     port: &dyn PreviewComPort,
//!     tabs: &mut TabRegistry,
//!     source_label: &str,
//!     url: &str,
//!     noopener: bool,
//!     complete_deferral: &mut dyn FnMut(&TabRegistry, &str),
//! ) -> Result<String, String>;
//! pub fn preview_permission_decision(kind: PermissionKind) -> tauri::webview::PermissionResponse;
//! pub fn validate_preview_navigation(tab_label: &str, url: &str) -> Result<(), String>;
//! ```
//!
//! New-window success returns the new child label. The shared handler suppresses
//! the native popup and routes child creation through the injected port, preserving
//! the source as opener unless `noopener` is set. It completes the deferral with
//! the committed registry and child label, after the child exists.
//! `FakePreviewCom::created_children(&self) -> Vec<(String, Option<String>)>`
//! records successful child creations as (label, opener label).
//! `FakePreviewCom::os_windows_created(&self) -> usize` counts top-level creations
//! observed by the same window-creation boundary.
//!
//! Errors are code-only: `forbidden_target` for invalid labels or blocked URLs,
//! `unknown_target` for a missing source, `too_many_tabs` at capacity, and
//! `operation_failed` for backend creation failure. Every preview tab uses the
//! permission decision and the navigation validator; the latter applies
//! `preview::is_allowed_preview_url`.

use usagii_lib::preview_com::{
    handle_new_window_requested, preview_permission_decision, validate_preview_navigation,
    FakePreviewCom, PermissionKind,
};
use usagii_lib::preview_tabs::{is_preview_tab_label, TabRegistry};

const POPUP_URL: &str = "https://example.com/popup";

#[test]
fn deferred_popup_creates_one_child_before_completion_without_an_os_window() {
    let port = FakePreviewCom::new();
    let mut tabs = TabRegistry::new();
    let source = tabs.open("https://example.com/").expect("source tab");
    let mut completions = Vec::new();
    let child = handle_new_window_requested(
        &port,
        &mut tabs,
        &source,
        POPUP_URL,
        false,
        &mut |tabs, label| {
            assert_eq!(tabs.len(), 2);
            assert_eq!(tabs.get(label).expect("child at completion").url, POPUP_URL);
            assert_eq!(
                port.created_children(),
                vec![(label.to_owned(), Some(source.clone()))]
            );
            completions.push(label.to_owned());
        },
    )
    .expect("route deferred popup");

    assert!(is_preview_tab_label(&child));
    assert_ne!(child, source);
    assert_eq!(tabs.len(), 2);
    assert_eq!(tabs.get(&child).expect("new tab record").url, POPUP_URL);
    assert_eq!(port.created_children(), vec![(child.clone(), Some(source))]);
    assert_eq!(port.os_windows_created(), 0);
    assert_eq!(completions, vec![child]);
}

#[test]
fn noopener_popup_creates_a_fresh_child_without_an_opener() {
    let port = FakePreviewCom::new();
    let mut tabs = TabRegistry::new();
    let source = tabs.open("https://example.com/").expect("source tab");
    let child =
        handle_new_window_requested(&port, &mut tabs, &source, POPUP_URL, true, &mut |_, _| {})
            .expect("route noopener popup");

    assert!(is_preview_tab_label(&child));
    assert_ne!(child, source);
    assert_eq!(tabs.len(), 2);
    assert_eq!(tabs.get(&child).expect("fresh tab record").url, POPUP_URL);
    assert_eq!(port.created_children(), vec![(child, None)]);
    assert_eq!(port.os_windows_created(), 0);
}

#[test]
fn permission_requests_fail_closed() {
    use tauri::webview::PermissionResponse;

    for kind in [
        PermissionKind::Camera,
        PermissionKind::Microphone,
        PermissionKind::Geolocation,
        PermissionKind::Unknown,
    ] {
        assert!(
            matches!(preview_permission_decision(kind), PermissionResponse::Deny),
            "must explicitly deny {kind:?}"
        );
    }
}

#[test]
fn every_tab_enforces_the_navigation_blocklist() {
    for index in 0..8 {
        let label = format!("preview-{index}");
        assert_eq!(validate_preview_navigation(&label, POPUP_URL), Ok(()));
        for url in [
            "http://tauri.localhost/",
            "https://main.tauri.localhost/",
            "http://localhost:1420/",
            "file:///C:/Windows/win.ini",
            "javascript:void(0)",
            "data:text/plain,blocked",
        ] {
            assert_eq!(
                validate_preview_navigation(&label, url),
                Err("forbidden_target".to_owned()),
                "{label} must block {url}"
            );
        }
    }
}
