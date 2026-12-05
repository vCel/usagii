use usagii_lib::preview_tabs::{tab_open, tab_open_with_builder, TabRegistry};

const URL: &str = "https://example.com/";

#[test]
fn open_returns_the_built_label_and_registers_one_entry_per_tab() {
    let mut registry = TabRegistry::new();
    let mut built = Vec::new();

    for count in 1..=2 {
        let label = tab_open_with_builder(&mut registry, URL, 2, |label, _| {
            built.push(label.to_owned());
            Ok(())
        })
        .expect("open tab");

        assert_eq!(built.len(), count);
        assert_eq!(label, built[count - 1]);
        assert_eq!(registry.len(), count);
        assert_eq!(registry.order(), built);
    }
}

#[test]
fn failed_build_restores_the_registry_and_releases_the_label() {
    let mut registry = TabRegistry::new();
    let first = tab_open(&mut registry, URL, 4).expect("open first existing tab");
    let second = tab_open(&mut registry, URL, 4).expect("open second existing tab");
    registry.switch(&first).expect("activate first tab");
    let mut attempted = None;

    assert_eq!(
        tab_open_with_builder(&mut registry, URL, 4, |label, _| {
            attempted = Some(label.to_owned());
            Err("build_failed".to_owned())
        }),
        Err("build_failed".to_owned())
    );
    let attempted = attempted.expect("attempted webview label");
    assert_eq!(registry.len(), 2);
    assert_eq!(registry.active(), Some(first.as_str()));
    assert_eq!(registry.order(), &[first, second]);
    assert!(registry.get(&attempted).is_none());

    let replacement = tab_open_with_builder(&mut registry, URL, 4, |label, _| {
        assert_eq!(label, attempted);
        Ok(())
    })
    .expect("retry tab open");
    assert_eq!(replacement, attempted);
    assert_eq!(registry.len(), 3);
}

#[test]
fn opening_past_the_cap_does_not_call_the_builder() {
    let mut registry = TabRegistry::new();
    let existing = tab_open(&mut registry, URL, 1).expect("fill the registry");

    assert_eq!(
        tab_open_with_builder(&mut registry, URL, 1, |_, _| panic!("unexpected build")),
        Err("too_many_tabs".to_owned())
    );
    assert_eq!(registry.order(), &[existing]);
}
