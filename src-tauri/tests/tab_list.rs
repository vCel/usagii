use serde_json::{json, to_value};
use usagii_lib::preview_tabs::{tab_list, tab_open, tab_switch, TabRegistry};

#[test]
fn empty_registry_has_no_tabs_or_active_id() {
    let result = tab_list(&TabRegistry::new(), "main").expect("list empty registry");

    assert_eq!(
        to_value(result).expect("serialize tab list"),
        json!({ "tabs": [], "activeTabId": null })
    );
}

#[test]
fn lists_snapshots_in_open_order_with_the_switched_tab_active() {
    let mut registry = TabRegistry::new();
    let first_url = "https://example.com/?view=first";
    let second_url = "https://example.org/";
    let first = tab_open(&mut registry, first_url, 16).expect("open first tab");
    let second = tab_open(&mut registry, second_url, 16).expect("open second tab");
    tab_switch(&mut registry, &first, &mut |_, _| {}).expect("switch to first tab");

    let result = tab_list(&registry, "main").expect("list tabs");
    let serialized = to_value(result).expect("serialize tab list");
    let snapshot = |id: &str, url: &str| {
        json!({
            "tabId": id,
            "label": id,
            "url": url,
            "title": "",
            "faviconUrl": null,
            "loading": false,
            "generation": 0,
            "canGoBack": false,
            "canGoForward": false
        })
    };
    assert_eq!(
        serialized,
        json!({
            "tabs": [snapshot(&first, first_url), snapshot(&second, second_url)],
            "activeTabId": first
        })
    );
    for tab in serialized["tabs"].as_array().expect("tabs array") {
        let id = tab["tabId"].as_str().expect("tab id");
        let digits = id.strip_prefix("preview-").expect("preview id prefix");
        assert!(!digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()));
    }
}

#[test]
fn non_main_callers_cannot_list_tabs() {
    let mut registry = TabRegistry::new();
    let tab_id = tab_open(&mut registry, "https://example.com/", 16).expect("open tab");

    for caller in [tab_id.as_str(), "preview", "other"] {
        assert_eq!(
            tab_list(&registry, caller).err().as_deref(),
            Some("unauthorized_window")
        );
    }
}
