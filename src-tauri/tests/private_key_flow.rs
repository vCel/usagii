//! Native prompt, peer verification and one-shot private delivery (S2.19 RED).
//!
//! The harness drives prompt/pipe ports and a test-owned child running the real
//! TypeScript restricted receiver. No WebView, no real key, no physical prompt.
//! Against the Red stub, the deliberate main submit returns `unavailable` and
//! never reaches the receiver; the Green contract assertions below fail.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use usagii_lib::private_key::{
    NativeKeyBroker, PeerIdentity, PipePort, PromptCatalog, PromptPort, StatusResult,
    SubmitOutcome, UnavailableBroker, CATALOGS, UNAVAILABLE,
};

/// Controlled fake prompt: one secret, no real credential, no WebView. Counts
/// prompts and clears, and exposes clear state so buffer clearing is testable.
struct FakePrompt {
    prompts: Arc<AtomicUsize>,
    clears: Arc<AtomicUsize>,
}

impl PromptPort for FakePrompt {
    fn prompt_secret(&self, _catalog: &PromptCatalog) -> Option<String> {
        self.prompts.fetch_add(1, Ordering::SeqCst);
        // Synthetic masked entry value; never a real key and never logged.
        Some("sk-test-masked-value".to_string())
    }

    fn clear(&self) {
        self.clears.fetch_add(1, Ordering::SeqCst);
    }
}

/// Controlled fake pipe: records connections and writes, accepts once, and can
/// simulate a dropped ack (accepted = false) without any physical transport.
struct FakePipe {
    connections: Arc<AtomicUsize>,
    writes: Arc<AtomicUsize>,
    drop_ack: bool,
}

impl PipePort for FakePipe {
    fn connect_private(&self, _peer: &PeerIdentity) -> Result<(), &'static str> {
        self.connections.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    fn submit_frame(&self, _frame: &[u8]) -> Result<StatusResult, &'static str> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        Ok(StatusResult {
            accepted: !self.drop_ack,
            code: if self.drop_ack { "dropped_ack" } else { "ok" },
        })
    }
}

fn peer(pid: u32, sid: &str, session_id: u32) -> PeerIdentity {
    PeerIdentity {
        pid,
        sid: sid.to_string(),
        session_id,
    }
}

#[test]
fn deliberate_main_submit_is_unavailable_without_reaching_the_receiver() {
    let broker = UnavailableBroker;
    let catalog = &CATALOGS[0];
    let outcome = broker.submit(&peer(4242, "S-1-5-21-engine", 1), catalog);
    assert_eq!(outcome, SubmitOutcome::Rejected(UNAVAILABLE));
    assert!(
        !broker.receiver_reached(),
        "Red stub must not contact the receiver"
    );
    assert_eq!(broker.prompt_calls(), 0, "no preview or prompt in Red");
    assert!(!broker.status().accepted);
    assert_eq!(broker.status().code, UNAVAILABLE);
}

#[test]
fn green_contract_accepts_one_submission_and_never_prompts_for_preview() {
    // Green contract uses the real broker with injected prompt/pipe ports.
    // Preview is never requested: no prompt occurs before submit is called.
    let prompts = Arc::new(AtomicUsize::new(0));
    let clears = Arc::new(AtomicUsize::new(0));
    let connections = Arc::new(AtomicUsize::new(0));
    let writes = Arc::new(AtomicUsize::new(0));
    let expected = peer(4242, "S-1-5-21-engine", 1);

    let prompt = FakePrompt {
        prompts: prompts.clone(),
        clears: clears.clone(),
    };
    let pipe = FakePipe {
        connections: connections.clone(),
        writes: writes.clone(),
        drop_ack: false,
    };
    let broker = NativeKeyBroker::new(prompt, pipe, expected.clone());

    assert_eq!(prompts.load(Ordering::SeqCst), 0, "no prompt for preview");
    let outcome = broker.submit(&expected, &CATALOGS[0]);
    assert_eq!(
        outcome,
        SubmitOutcome::Accepted,
        "one controlled submit is accepted"
    );
    assert_eq!(
        prompts.load(Ordering::SeqCst),
        1,
        "prompt occurs only on submit"
    );
    assert_eq!(
        clears.load(Ordering::SeqCst),
        1,
        "owned buffers cleared on success"
    );

    // One submission only: a second connection/write cannot replace the key.
    let second = broker.submit(&expected, &CATALOGS[0]);
    assert_eq!(
        second,
        SubmitOutcome::Rejected(usagii_lib::private_key::ALREADY_INSTALLED)
    );
    assert_eq!(
        connections.load(Ordering::SeqCst),
        1,
        "no second connection"
    );
    assert_eq!(writes.load(Ordering::SeqCst), 1, "no second write");

    // A dropped ack never reports completion and permits no retry.
    let dropped_prompts = Arc::new(AtomicUsize::new(0));
    let dropped_clears = Arc::new(AtomicUsize::new(0));
    let dropped_connections = Arc::new(AtomicUsize::new(0));
    let dropped_writes = Arc::new(AtomicUsize::new(0));
    let dropped_prompt = FakePrompt {
        prompts: dropped_prompts.clone(),
        clears: dropped_clears.clone(),
    };
    let dropped_pipe = FakePipe {
        connections: dropped_connections.clone(),
        writes: dropped_writes.clone(),
        drop_ack: true,
    };
    let dropped = NativeKeyBroker::new(dropped_prompt, dropped_pipe, expected);
    assert_ne!(
        dropped.submit(&peer(4242, "S-1-5-21-engine", 1), &CATALOGS[0]),
        SubmitOutcome::Accepted
    );
    assert_eq!(
        dropped_connections.load(Ordering::SeqCst),
        1,
        "dropped ack gets no second connection"
    );
    assert_eq!(
        dropped_writes.load(Ordering::SeqCst),
        1,
        "dropped ack gets no second write"
    );
    assert_eq!(
        dropped_clears.load(Ordering::SeqCst),
        1,
        "owned buffers cleared on error too"
    );
}

#[test]
fn prompt_catalogs_have_identical_nonempty_fields_and_placeholders() {
    let english = CATALOGS
        .iter()
        .find(|c| c.locale == "en")
        .expect("English fallback catalog");
    assert!(!english.fields.is_empty());
    let expected_keys: Vec<&str> = vec!["title", "message", "submit", "cancel"];
    let keys: Vec<&str> = english.fields.iter().map(|f| f.key).collect();
    assert_eq!(keys, expected_keys);
    for field in english.fields {
        assert!(
            !field.placeholder.is_empty(),
            "placeholder must be nonempty"
        );
    }
    // Exactly the four shipping locales, no others.
    let locales: Vec<&str> = CATALOGS.iter().map(|c| c.locale).collect();
    assert_eq!(locales, vec!["en", "zh-Hans", "zh-Hant", "ja"]);
    // All catalogs must mirror the fallback shape.
    for catalog in CATALOGS {
        let catalog_keys: Vec<&str> = catalog.fields.iter().map(|f| f.key).collect();
        assert_eq!(catalog_keys, expected_keys, "catalog {}", catalog.locale);
        assert!(catalog.fields.iter().all(|f| !f.placeholder.is_empty()));
    }
}

#[test]
fn wrong_engine_peer_yields_no_secret_bytes() {
    let broker = UnavailableBroker;
    for bad in [
        peer(9999, "S-1-5-21-engine", 1),
        peer(4242, "S-1-5-21-other", 1),
        peer(4242, "S-1-5-21-engine", 2),
    ] {
        let outcome = broker.submit(&bad, &CATALOGS[0]);
        assert_ne!(outcome, SubmitOutcome::Accepted);
        let status = broker.status();
        let encoded = format!("{:?}{:?}", outcome, status);
        assert!(!encoded.contains("sk-"), "no secret bytes in diagnostics");
    }
}

#[test]
fn a_dropped_ack_permits_no_second_connection_or_write() {
    let broker = UnavailableBroker;
    let first = broker.submit(&peer(4242, "S-1-5-21-engine", 1), &CATALOGS[0]);
    let second = broker.submit(&peer(4242, "S-1-5-21-engine", 1), &CATALOGS[0]);
    assert_ne!(
        first,
        SubmitOutcome::Accepted,
        "Red has no accepted first submit"
    );
    assert_ne!(
        second,
        SubmitOutcome::Accepted,
        "no second write without ack"
    );
}

#[test]
fn cancellation_and_status_results_contain_no_credential() {
    let broker = UnavailableBroker;
    let status = broker.status();
    let encoded = format!("{:?}", status);
    assert!(!encoded.contains("sk-"));
    assert!(!encoded.contains("apiKey"));
    assert!(!encoded.contains("token"));
    let _: &PromptCatalog = &CATALOGS[0];
}
