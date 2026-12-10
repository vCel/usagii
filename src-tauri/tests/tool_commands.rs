//! S11.11 RED contract for `usagii_lib::preview_com`.
//!
//! ```text
//! open_devtools(label: &str, user_initiated: bool, open: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String>
//! set_zoom(port: &dyn PreviewComPort, label: &str, factor: f64) -> Result<(), String>
//! clear_data(port: &dyn PreviewComPort, label: &str) -> Result<(), String>
//! find_in_page(port: &dyn PreviewComPort, label: &str, text: &str) -> Result<String, String>
//! set_color_scheme(port: &dyn PreviewComPort, label: &str, scheme: &str) -> Result<(), String>
//! open_external(url: &str, shell_open: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String>
//! ```
//!
//! Errors are code-only: `forbidden_target` for invalid tab labels,
//! `user_action_required` for DevTools without user action, `find_unsupported`
//! for a port reporting `unsupported`, `invalid_color_scheme` for invalid
//! schemes, and `invalid_url` for malformed or non-HTTP(S) external URLs.
//! The production external opener is the shell plugin's allowlisted opener.
//!
//! The port gains `clear_profile_data(&self, DataProfile, BTreeSet<DataKind>)
//! -> Result<(), String>`. The fake exposes `clear_data_requests(&self)
//! -> Vec<(DataProfile, BTreeSet<DataKind>)>` and `zoom_factors(&self) -> Vec<f64>`.
//! `DataProfile::SharedPreview` identifies one profile for all preview tabs,
//! separate from main; the only requested `DataKind`s are `Cache` and `Cookies`.

use std::collections::BTreeSet;

use usagii_lib::preview_com::{
    clear_data, find_in_page, open_devtools, open_external, set_color_scheme, set_zoom, DataKind,
    DataProfile, FakePreviewCom,
};

#[test]
fn devtools_rejects_non_preview_tab_labels_before_opening() {
    for label in [
        "main",
        "preview",
        "preview-",
        "preview-a",
        "preview-1x",
        "*",
        "",
    ] {
        assert_eq!(
            open_devtools(label, true, |_| panic!("opened DevTools for {label:?}")),
            Err("forbidden_target".to_string()),
            "label {label:?}",
        );
    }
}

#[test]
fn devtools_only_opens_for_user_action_on_a_preview_tab() {
    let mut opened = Vec::new();
    let mut open = |label: &str| {
        opened.push(label.to_string());
        Ok(())
    };

    assert_eq!(
        open_devtools("preview-3", false, &mut open),
        Err("user_action_required".to_string())
    );
    assert_eq!(open_devtools("preview-3", true, open), Ok(()));
    assert_eq!(opened, ["preview-3"]);
}

#[test]
fn zoom_sends_a_clamped_factor_to_the_preview_port() {
    let port = FakePreviewCom::new();
    for factor in [0.25, 0.5, 1.25, 2.0, 3.0] {
        assert_eq!(set_zoom(&port, "preview-0", factor), Ok(()));
    }
    assert_eq!(port.zoom_factors(), [0.5, 0.5, 1.25, 2.0, 2.0]);
}

#[test]
fn clear_data_requests_only_cache_and_cookies_for_the_shared_preview_profile() {
    let port = FakePreviewCom::new();
    for label in ["preview-0", "preview-7"] {
        assert_eq!(clear_data(&port, label), Ok(()));
    }
    let kinds = BTreeSet::from([DataKind::Cache, DataKind::Cookies]);
    assert_eq!(
        port.clear_data_requests(),
        [
            (DataProfile::SharedPreview, kinds.clone()),
            (DataProfile::SharedPreview, kinds),
        ]
    );
}

#[test]
fn find_reports_an_unsupported_runtime_without_panicking() {
    let port = FakePreviewCom::new();
    port.set_supported(false);
    assert_eq!(
        find_in_page(&port, "preview-0", "needle"),
        Err("find_unsupported".to_string())
    );

    port.set_supported(true);
    assert!(find_in_page(&port, "preview-0", "needle").is_ok());
    assert_eq!(port.calls(), ["find", "find"]);
}

#[test]
fn color_scheme_accepts_only_light_dark_and_system() {
    let port = FakePreviewCom::new();
    for scheme in ["light", "dark", "system"] {
        assert_eq!(set_color_scheme(&port, "preview-0", scheme), Ok(()));
    }
    for scheme in ["auto", "sepia", "Light", ""] {
        assert_eq!(
            set_color_scheme(&port, "preview-0", scheme),
            Err("invalid_color_scheme".to_string()),
            "scheme {scheme:?}",
        );
    }
    assert_eq!(port.calls(), ["theme", "theme", "theme"]);
}

#[test]
fn external_open_sends_http_and_https_to_the_shell_opener() {
    let urls = ["http://example.com/path", "https://example.com/path"];
    let mut opened = Vec::new();
    for url in urls {
        assert_eq!(
            open_external(url, |target| {
                opened.push(target.to_string());
                Ok(())
            }),
            Ok(())
        );
    }
    assert_eq!(opened, urls);
}

#[test]
fn external_open_sends_the_normalized_url_never_the_raw_input() {
    let mut opened = Vec::new();
    assert_eq!(
        open_external(" https://example.com/a b\"c\n ", |target| {
            opened.push(target.to_string());
            Ok(())
        }),
        Ok(())
    );
    assert_eq!(opened, ["https://example.com/a%20b%22c"]);
}

#[test]
fn external_open_rejects_disallowed_schemes_and_non_urls_before_shell_open() {
    for url in [
        "javascript:alert(1)",
        "file:///C:/example.txt",
        "tauri://localhost/",
        "data:text/plain,example",
        "ftp://example.com/",
        "not a URL",
        "https://",
    ] {
        assert_eq!(
            open_external(url, |_| panic!("sent {url:?} to the shell opener")),
            Err("invalid_url".to_string()),
            "URL {url:?}",
        );
    }
}
