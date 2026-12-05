use serde_json::{json, to_value};
use std::sync::Arc;
use usagii_lib::preview_events::{
    begin_relay_navigation, commit_relay_navigation, forget_relay_token, is_relayed_shortcut,
    key_relay_script, mint_relay_token, relay_key, KeyRelayPayload, RecordingEventSink,
    TabEventState, KEY_RELAY_CHANNEL, KEY_RELAY_SCRIPT,
};

fn tokened(token: &str, key: &str, ctrl: bool) -> String {
    json!({
        "token": token,
        "key": key,
        "ctrlKey": ctrl,
        "shiftKey": false,
        "altKey": false,
        "metaKey": false,
        "isComposing": false,
    })
    .to_string()
}

fn key(key: &str, ctrl: bool, shift: bool, alt: bool, meta: bool) -> KeyRelayPayload {
    KeyRelayPayload {
        key: key.to_string(),
        ctrl_key: ctrl,
        shift_key: shift,
        alt_key: alt,
        meta_key: meta,
        is_composing: false,
    }
}

fn message(key: &str, ctrl: bool) -> String {
    json!({
        "key": key,
        "ctrlKey": ctrl,
        "shiftKey": false,
        "altKey": false,
        "metaKey": false,
        "isComposing": false,
    })
    .to_string()
}

#[test]
fn the_injected_script_has_no_network_eval_or_typing_path() {
    for forbidden in [
        "fetch",
        "XMLHttpRequest",
        "WebSocket",
        "sendBeacon",
        "EventSource",
        "eval",
        "Function(",
        "import(",
        "setTimeout",
        "setInterval",
        "keypress",
        "keyup",
        "input",
        "innerHTML",
        "cookie",
        "Storage",
        "location",
        ".code",
        "value",
    ] {
        assert!(
            !KEY_RELAY_SCRIPT.contains(forbidden),
            "relay script must not contain {forbidden}"
        );
    }
    assert!(KEY_RELAY_SCRIPT.contains("'keydown'"));
    assert!(KEY_RELAY_SCRIPT.contains("chrome.webview"));
    assert!(KEY_RELAY_SCRIPT.contains("postMessage"));
    assert!(KEY_RELAY_SCRIPT.contains("isComposing"));
}

#[test]
fn only_the_r12_shortcut_set_is_relayed_and_never_typing() {
    for code in 0x20u8..0x7f {
        let ch = (code as char).to_string();
        assert!(!is_relayed_shortcut(&key(&ch, false, false, false, false)));
        assert!(!is_relayed_shortcut(&key(&ch, false, true, false, false)));
        assert!(!is_relayed_shortcut(&key(&ch, false, false, true, false)));
    }
    for named in [
        "Enter",
        "Backspace",
        "Tab",
        "Delete",
        "ArrowLeft",
        "Dead",
        "Process",
    ] {
        assert!(!is_relayed_shortcut(&key(
            named, false, false, false, false
        )));
        assert!(!is_relayed_shortcut(&key(named, false, true, false, false)));
    }
    for unlisted in ["a", "c", "v", "x", "z", "s", "1"] {
        assert!(!is_relayed_shortcut(&key(
            unlisted, true, false, false, false
        )));
    }
    let mut composing = key("t", true, false, false, false);
    composing.is_composing = true;
    assert!(!is_relayed_shortcut(&composing));

    for allowed in [
        key("t", true, false, false, false),
        key("w", true, false, false, false),
        key("T", true, true, false, false),
        key("l", true, false, false, false),
        key("Tab", true, false, false, false),
        key("Tab", true, true, false, false),
        key("r", true, false, false, false),
        key("R", true, true, false, false),
        key("f", true, false, false, false),
        key("t", false, false, false, true),
        key("ArrowLeft", false, false, true, false),
        key("ArrowRight", false, false, true, false),
        key("F5", false, false, false, false),
        key("Escape", false, false, false, false),
    ] {
        assert!(is_relayed_shortcut(&allowed), "{allowed:?}");
    }
}

#[test]
fn the_rust_side_relays_only_preview_tabs_and_only_to_the_main_event_channel() {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let token = mint_relay_token("preview-2").expect("preview tab token");
    assert!(mint_relay_token("main").is_none());

    for source in ["main", "preview-", "preview-1a", "xpreview-1", ""] {
        assert!(!relay_key(&state, source, &tokened(&token, "t", true)));
    }
    assert!(!relay_key(
        &state,
        "preview-2",
        &tokened(&token, "a", false)
    ));
    assert!(!relay_key(&state, "preview-2", &tokened(&token, "a", true)));
    assert!(!relay_key(&state, "preview-2", "not json"));
    assert!(!relay_key(
        &state,
        "preview-2",
        &json!({ "token": token, "key": "t", "ctrlKey": true, "shiftKey": false,
            "altKey": false, "metaKey": false, "isComposing": false, "text": "secret" })
        .to_string()
    ));
    assert!(!relay_key(
        &state,
        "preview-2",
        &json!({ "token": token, "key": "t", "ctrlKey": true }).to_string()
    ));
    assert!(sink.key_emissions().is_empty());

    assert!(relay_key(&state, "preview-2", &tokened(&token, "t", true)));
    let emissions = sink.key_emissions();
    assert_eq!(emissions.len(), 1);
    let (target, channel, payload) = &emissions[0];
    assert_eq!(*target, "main");
    assert_eq!(*channel, KEY_RELAY_CHANNEL);
    assert_eq!(KEY_RELAY_CHANNEL, "preview-key-relay");
    assert_eq!(
        to_value(payload).expect("serialize"),
        json!({
            "key": "t",
            "ctrlKey": true,
            "shiftKey": false,
            "altKey": false,
            "metaKey": false,
            "isComposing": false,
        })
    );
    assert!(sink.emissions().is_empty());
}

#[test]
fn the_layout_chords_are_relayed_only_with_control_alone_and_outside_editable_fields() {
    for chord in ["b", "B", "i", "\\", "`"] {
        assert!(
            is_relayed_shortcut(&key(chord, true, false, false, false)),
            "{chord}"
        );
        assert!(
            is_relayed_shortcut(&key(chord, false, false, false, true)),
            "{chord}"
        );
        assert!(
            !is_relayed_shortcut(&key(chord, true, true, false, false)),
            "{chord}"
        );
        assert!(
            !is_relayed_shortcut(&key(chord, true, false, true, false)),
            "{chord}"
        );
        assert!(
            !is_relayed_shortcut(&key(chord, false, false, false, false)),
            "{chord}"
        );
        let mut composing = key(chord, true, false, false, false);
        composing.is_composing = true;
        assert!(!is_relayed_shortcut(&composing), "{chord}");
    }
    assert!(KEY_RELAY_SCRIPT.contains(r"const layoutKeys = ['b', 'i', '\\', '`'];"));
    assert!(KEY_RELAY_SCRIPT.contains("isContentEditable"));
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let token = mint_relay_token("preview-3").expect("preview tab token");
    for chord in ["b", "i", "\\", "`"] {
        assert!(
            relay_key(&state, "preview-3", &tokened(&token, chord, true)),
            "{chord}"
        );
    }
    let keys: Vec<String> = sink
        .key_emissions()
        .into_iter()
        .map(|(_, _, payload)| payload.key)
        .collect();
    assert_eq!(keys, ["b", "i", "\\", "`"]);
}

#[test]
fn each_tab_gets_an_unpredictable_token_injected_into_its_own_script() {
    let first = mint_relay_token("preview-40").expect("token");
    let second = mint_relay_token("preview-41").expect("token");
    let recreated = mint_relay_token("preview-40").expect("token");
    for token in [&first, &second, &recreated] {
        assert_eq!(token.len(), 64);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(!token.contains("preview"));
    }
    assert_ne!(first, second);
    assert_ne!(first, recreated);

    let script = key_relay_script(&first);
    assert!(script.contains(&format!("const token = '{first}';")));
    assert!(!script.contains(&second));
    assert!(!KEY_RELAY_SCRIPT.contains(&first));
    assert!(script.contains("host.postMessage.bind(host)"));
    assert!(script.contains("token,"));
    assert!(key_relay_script("x'; alert(1); '").contains("const token = '';"));
}

#[test]
fn a_missing_wrong_or_other_tab_token_is_dropped_before_the_key_is_acted_on() {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let mine = mint_relay_token("preview-50").expect("token");
    let other = mint_relay_token("preview-51").expect("token");

    assert!(!relay_key(&state, "preview-50", &message("t", true)));
    assert!(!relay_key(&state, "preview-50", &tokened("", "t", true)));
    assert!(!relay_key(
        &state,
        "preview-50",
        &tokened(&other, "t", true)
    ));
    let mut flipped = mine.clone().into_bytes();
    flipped[0] = if flipped[0] == b'0' { b'1' } else { b'0' };
    let flipped = String::from_utf8(flipped).expect("ascii");
    assert!(!relay_key(
        &state,
        "preview-50",
        &tokened(&flipped, "t", true)
    ));
    assert!(!relay_key(
        &state,
        "preview-50",
        &tokened(&mine[..63], "t", true)
    ));
    assert!(!relay_key(
        &state,
        "preview-50",
        &json!({ "token": 1, "key": "t", "ctrlKey": true, "shiftKey": false,
            "altKey": false, "metaKey": false, "isComposing": false })
        .to_string()
    ));
    assert!(!relay_key(&state, "preview-52", &tokened(&mine, "t", true)));
    assert!(!relay_key(&state, "main", &tokened(&mine, "t", true)));
    assert!(sink.key_emissions().is_empty());

    assert!(relay_key(&state, "preview-50", &tokened(&mine, "w", true)));
    assert!(relay_key(
        &state,
        "preview-51",
        &tokened(&other, "F5", false)
    ));
    let emitted: Vec<serde_json::Value> = sink
        .key_emissions()
        .into_iter()
        .map(|(_, _, payload)| to_value(payload).expect("serialize"))
        .collect();
    assert_eq!(emitted.len(), 2);
    for payload in &emitted {
        assert!(payload.get("token").is_none());
        assert!(!payload.to_string().contains(&mine));
        assert!(!payload.to_string().contains(&other));
    }

    forget_relay_token("preview-50");
    assert!(!relay_key(&state, "preview-50", &tokened(&mine, "w", true)));
    assert_eq!(sink.key_emissions().len(), 2);
}

#[test]
fn a_navigation_rotates_the_token_so_the_new_document_never_inherits_the_old_one() {
    let sink = Arc::new(RecordingEventSink::default());
    let state = TabEventState::new(sink.clone());
    let created = mint_relay_token("preview-60").expect("token");
    assert!(begin_relay_navigation("main", 1).is_none());

    let next = begin_relay_navigation("preview-60", 7).expect("fresh token");
    assert_ne!(next, created);
    assert!(
        begin_relay_navigation("preview-60", 7).is_none(),
        "a redirect keeps its navigation's token"
    );
    assert!(relay_key(
        &state,
        "preview-60",
        &tokened(&created, "t", true)
    ));

    commit_relay_navigation("preview-60", 6);
    assert!(relay_key(
        &state,
        "preview-60",
        &tokened(&created, "t", true)
    ));

    commit_relay_navigation("preview-60", 7);
    assert!(!relay_key(
        &state,
        "preview-60",
        &tokened(&created, "t", true)
    ));
    assert!(relay_key(&state, "preview-60", &tokened(&next, "t", true)));

    let third = begin_relay_navigation("preview-60", 8).expect("fresh token");
    commit_relay_navigation("preview-60", 8);
    assert_ne!(third, next);
    assert!(!relay_key(&state, "preview-60", &tokened(&next, "t", true)));
    assert!(relay_key(&state, "preview-60", &tokened(&third, "t", true)));
    assert_eq!(sink.key_emissions().len(), 4);
}
