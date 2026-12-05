//! S11.4 (RED contract): command validation, capability and isolation-proof rules.
//! Tests only: no Rust command wiring yet (that is P1.3/P1.4).

use usagii_lib::preview::{
    assert_all_capabilities_exclude_preview, assert_capability_excludes_preview,
    is_allowed_preview_url,
};
use usagii_lib::preview_tabs::{
    capability_grants_preview, is_preview_tab_label, validate_command_caller,
};

#[test]
fn every_future_command_validates_preview_tab_labels() {
    for bad in ["main", "preview", "preview.1", "preview x", "*", ""] {
        assert!(
            validate_command_caller("main", bad).is_err(),
            "reject tab {bad:?}"
        );
    }
    assert!(validate_command_caller("main", "preview-0").is_ok());
    assert!(is_preview_tab_label("preview-7"));
}

#[test]
fn caller_must_be_main_webview_or_window() {
    for caller in ["preview", "preview-0", "*", "settings", ""] {
        assert!(validate_command_caller(caller, "preview-0").is_err());
    }
    assert!(validate_command_caller("main", "preview-0").is_ok());
}

#[test]
fn capabilities_never_grant_preview_exact_or_prefix() {
    let fixtures = [
        r#"{"windows":[],"webviews":["main"]}"#,
        r#"{"windows":["preview"],"webviews":["main"]}"#,
        r#"{"windows":[],"webviews":["main","*"]}"#,
        r#"{"windows":[],"webviews":["main","preview-0"]}"#,
    ];
    assert!(assert_capability_excludes_preview(fixtures[0]).is_ok());
    assert!(!capability_grants_preview(fixtures[0]));
    for bad in &fixtures[1..] {
        // Exact preview and wildcard are rejected by the existing guard;
        // `preview-<n>` prefixes are rejected by the M11 test hook below.
        if bad.contains("preview-0") {
            assert!(
                capability_grants_preview(bad),
                "prefix capability must be detected: {bad}"
            );
        } else {
            assert!(
                assert_capability_excludes_preview(bad).is_err(),
                "capability {bad}"
            );
            assert!(
                capability_grants_preview(bad),
                "capability must be flagged unsafe: {bad}"
            );
        }
    }

    let manifest = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let caps = manifest.join("capabilities");
    assert!(assert_all_capabilities_exclude_preview(&caps).is_ok());
    let raw = std::fs::read_to_string(caps.join("default.json")).expect("capability file");
    assert!(raw.contains("\"webviews\": [\"main\"]") || raw.contains("\"webviews\":[\"main\"]"));
    assert!(!raw.contains("\"preview-"));
}

#[test]
fn devtools_target_and_external_open_are_restricted_by_code() {
    // A devtools command must refuse `main` and any non-preview label.
    assert!(validate_command_caller("main", "main").is_err());
    assert!(validate_command_caller("main", "preview-3").is_ok());
    // External-open accepts only http/https targets; blocklist stays in preview::is_allowed_preview_url.
    assert!(is_allowed_preview_url("https://example.com/"));
    assert!(!is_allowed_preview_url("file:///C:/Windows/win.ini"));
    assert!(!is_allowed_preview_url("javascript:alert(1)"));
    assert!(!is_allowed_preview_url("http://localhost:1420/"));
    assert!(!is_allowed_preview_url("tauri://localhost/"));
}
