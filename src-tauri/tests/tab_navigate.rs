use usagii_lib::preview_tabs::{tab_navigate, TabRegistry};

const INITIAL_URL: &str = "https://example.test/";

#[derive(Default)]
struct RecordingBackend {
    calls: Vec<(String, String)>,
    error: Option<String>,
}

impl RecordingBackend {
    fn navigate(&mut self, label: &str, url: &str) -> Option<Result<(), String>> {
        self.calls.push((label.to_owned(), url.to_owned()));
        Some(self.error.clone().map_or(Ok(()), Err))
    }
}

#[test]
fn allowed_urls_navigate_only_the_requested_tab() {
    let mut tabs = TabRegistry::new();
    let requested = tabs.open(INITIAL_URL).unwrap();
    let active = tabs.open(INITIAL_URL).unwrap();
    let mut backend = RecordingBackend::default();
    let urls = ["http://example.test/one", "https://example.test/two"];

    for url in urls {
        assert_eq!(
            tab_navigate(&tabs, &requested, url, |label, url| backend
                .navigate(label, url)),
            Ok(())
        );
    }
    assert_eq!(
        backend.calls,
        urls.map(|url| (requested.clone(), url.to_owned()))
    );
    assert_eq!(tabs.active(), Some(active.as_str()));
    assert_eq!(tabs.get(&requested).unwrap().url, INITIAL_URL);
}

#[test]
fn unknown_and_malformed_targets_never_reach_the_backend() {
    let mut tabs = TabRegistry::new();
    tabs.open(INITIAL_URL).unwrap();
    let mut backend = RecordingBackend::default();

    for (label, code) in [
        ("preview-99", "unknown_target"),
        ("main", "forbidden_target"),
        ("preview", "forbidden_target"),
        ("preview-", "forbidden_target"),
        ("preview-x", "forbidden_target"),
    ] {
        assert_eq!(
            tab_navigate(&tabs, label, INITIAL_URL, |label, url| backend
                .navigate(label, url)),
            Err(code.to_owned())
        );
    }
    assert!(backend.calls.is_empty());
}

#[test]
fn blocked_urls_never_reach_the_backend() {
    let mut tabs = TabRegistry::new();
    let tab = tabs.open(INITIAL_URL).unwrap();
    let mut backend = RecordingBackend::default();

    for url in [
        "javascript:void(0)",
        "file:///C:/Windows/win.ini",
        "data:text/plain,blocked",
        "tauri://localhost/",
        "http://tauri.localhost/",
        "https://main.tauri.localhost/",
        "http://localhost:1420/",
    ] {
        assert_eq!(
            tab_navigate(&tabs, &tab, url, |label, url| backend.navigate(label, url)),
            Err("forbidden_target".to_owned())
        );
    }
    assert!(backend.calls.is_empty());
}

#[test]
fn missing_webview_and_backend_failure_return_only_codes() {
    let mut tabs = TabRegistry::new();
    let tab = tabs.open(INITIAL_URL).unwrap();
    let mut backend = RecordingBackend {
        error: Some("navigation failed: https://example.test/?token=private".to_owned()),
        ..Default::default()
    };

    assert_eq!(
        tab_navigate(&tabs, &tab, INITIAL_URL, |_, _| None),
        Err("unknown_target".to_owned())
    );
    assert_eq!(
        tab_navigate(&tabs, &tab, INITIAL_URL, |label, url| backend
            .navigate(label, url)),
        Err("operation_failed".to_owned())
    );
}
