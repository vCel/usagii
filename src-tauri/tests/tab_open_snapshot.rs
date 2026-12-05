use serde_json::{json, to_value};
use usagii_lib::preview_tabs::{tab_list, tab_open_snapshot_with_builder, TabRegistry};

#[test]
fn opening_a_tab_returns_its_list_snapshot_under_the_built_label() {
    let mut registry = TabRegistry::new();
    let mut built = Vec::new();

    for (index, url) in ["https://example.com/", "https://example.org/"]
        .into_iter()
        .enumerate()
    {
        let snapshot = tab_open_snapshot_with_builder(&mut registry, url, 2, |label, built_url| {
            assert_eq!(built_url, url);
            built.push(label.to_owned());
            Ok(())
        })
        .expect("open tab");

        let response = to_value(snapshot).expect("serialize open response");
        assert_eq!(built.len(), index + 1);
        let label = &built[index];
        assert_eq!(
            response,
            json!({
                "tabId": label,
                "label": label,
                "url": url,
                "title": "",
                "faviconUrl": null,
                "loading": false,
                "generation": 0,
                "canGoBack": false,
                "canGoForward": false,
            })
        );
        let list =
            to_value(tab_list(&registry, "main").expect("list tabs")).expect("serialize tab list");
        assert_eq!(response, list["tabs"][index]);
        assert_eq!(registry.len(), index + 1);
        assert_eq!(registry.order(), built);
    }
}
