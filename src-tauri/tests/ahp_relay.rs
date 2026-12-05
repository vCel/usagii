//! AHP relay over a real named pipe: forwarding, outbound validation, hotkey aborts, teardown.

#![cfg(windows)]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ServerOptions;
use usagii_lib::ahp_relay::{AhpRelay, AhpRelayError, AhpSink, AHP_PIPE_SUFFIX, MAX_INBOUND_BYTES};

const T1: &str = "11111111-1111-4111-8111-111111111111";

#[derive(Default)]
struct Collect {
    frames: Mutex<Vec<String>>,
    statuses: Mutex<Vec<bool>>,
}

impl AhpSink for Collect {
    fn frame(&self, line: &str) {
        self.frames.lock().unwrap().push(line.to_string());
    }
    fn status(&self, connected: bool) {
        self.statuses.lock().unwrap().push(connected);
    }
}

fn unique_engine_pipe() -> String {
    static NEXT_PIPE: AtomicUsize = AtomicUsize::new(0);
    let id = NEXT_PIPE.fetch_add(1, Ordering::Relaxed);
    format!(r"\\.\pipe\usagii-relay-test-{}-{id}", std::process::id())
}

async fn wait_for(check: impl Fn() -> bool) {
    for _ in 0..200 {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("condition not met in time");
}

#[tokio::test]
async fn relays_both_directions_aborts_running_turns_and_reports_teardown() {
    let engine_pipe = unique_engine_pipe();
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(format!("{engine_pipe}{AHP_PIPE_SUFFIX}"))
        .expect("server");
    let relay = AhpRelay::new(&engine_pipe);
    assert_eq!(
        relay.send(r#"{"a":1}"#).await,
        Err(AhpRelayError::NotConnected)
    );

    let sink = Arc::new(Collect::default());
    let connect = relay.connect(sink.clone());
    let (connected, accepted) = tokio::join!(connect, server.connect());
    assert!(connected.expect("connect"));
    accepted.expect("accept");
    assert!(!relay.connect(sink.clone()).await.expect("idempotent"));
    assert_eq!(*sink.statuses.lock().unwrap(), vec![true]);

    let mut server = BufReader::new(server);
    // Engine → WebView: handshake reply then a started turn.
    let started = format!(
        r#"[{{"serverSeq":"1","threadId":"{T1}","timestamp":1,"payload":{{"kind":"turn.status","status":"started"}}}}]"#
    );
    server
        .get_mut()
        .write_all(
            format!(
                "{}\n{started}\n",
                r#"{"connectionId":"ahp-1","currentServerSeq":"0","oldestRetainedSeq":"0","needsFullReload":false}"#
            )
            .as_bytes(),
        )
        .await
        .expect("write");
    wait_for(|| sink.frames.lock().unwrap().len() == 2).await;
    assert_eq!(relay.running_threads(), vec![T1.to_string()]);

    // WebView → engine, and invalid frames never reach the pipe.
    relay
        .send(r#"{"clientType":"tauri-desktop","clientId":"window-primary"}"#)
        .await
        .expect("send");
    assert_eq!(
        relay.send("{\"a\":1}\n{}").await,
        Err(AhpRelayError::InvalidFrame)
    );
    let mut line = String::new();
    server.read_line(&mut line).await.expect("read");
    assert!(line.contains("tauri-desktop"));

    // Hotkey fast path: one abort_turn per running thread.
    assert_eq!(relay.abort_running().await, 1);
    line.clear();
    server.read_line(&mut line).await.expect("read abort");
    let abort: Value = serde_json::from_str(line.trim()).expect("json");
    assert_eq!(abort["type"], "abort_turn");
    assert_eq!(abort["threadId"], T1);

    // Engine closes the pipe: the relay reports disconnect and forgets running turns.
    drop(server);
    wait_for(|| sink.statuses.lock().unwrap().len() == 2).await;
    assert_eq!(*sink.statuses.lock().unwrap(), vec![true, false]);
    assert!(!relay.is_connected().await);
    assert!(relay.running_threads().is_empty());
}

#[tokio::test]
async fn failed_write_notifies_its_sink_once_and_allows_reconnect() {
    let engine_pipe = unique_engine_pipe();
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(format!("{engine_pipe}{AHP_PIPE_SUFFIX}"))
        .expect("server");
    let relay = AhpRelay::new(&engine_pipe);
    let old_sink = Arc::new(Collect::default());
    assert!(relay.connect(old_sink.clone()).await.expect("connect"));
    server.connect().await.expect("accept");

    // On the current-thread runtime, send takes the live lock before the EOF task can run.
    server.disconnect().expect("disconnect server");
    assert_eq!(relay.send("{}").await, Err(AhpRelayError::Io));
    assert!(!relay.is_connected().await);
    assert_eq!(*old_sink.statuses.lock().unwrap(), vec![true, false]);

    // A disconnected instance won't accept another client until re-armed.
    let replacement = ServerOptions::new()
        .create(relay.pipe_name())
        .expect("replacement server");
    drop(server);
    let new_sink = Arc::new(Collect::default());
    assert!(relay.connect(new_sink.clone()).await.expect("reconnect"));
    replacement.connect().await.expect("accept reconnect");
    assert!(relay.send("{}").await.is_ok());
    let mut server = BufReader::new(replacement);
    let mut line = String::new();
    server
        .read_line(&mut line)
        .await
        .expect("read after reconnect");
    assert_eq!(line, "{}\n");
    assert_eq!(*new_sink.statuses.lock().unwrap(), vec![true]);
    assert_eq!(*old_sink.statuses.lock().unwrap(), vec![true, false]);

    drop(server);
    wait_for(|| new_sink.statuses.lock().unwrap().len() == 2).await;
    assert_eq!(*new_sink.statuses.lock().unwrap(), vec![true, false]);
    assert_eq!(*old_sink.statuses.lock().unwrap(), vec![true, false]);
}

#[tokio::test]
async fn caps_each_inbound_line_without_waiting_for_a_newline() {
    let relay = AhpRelay::new(&unique_engine_pipe());
    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(relay.pipe_name())
        .expect("server");
    let sink = Arc::new(Collect::default());
    assert!(relay.connect(sink.clone()).await.expect("connect"));
    server.connect().await.expect("accept");

    let padding = [b' '; 64 * 1024];
    let mut remaining = MAX_INBOUND_BYTES - b"{}\n".len();
    while remaining > 0 {
        let len = remaining.min(padding.len());
        server.write_all(&padding[..len]).await.expect("padding");
        remaining -= len;
    }
    server
        .write_all("{}\n{\"next\":\"雪\"}\r\n".as_bytes())
        .await
        .expect("boundary and next frame");
    wait_for(|| sink.frames.lock().unwrap().len() == 2).await;
    assert_eq!(*sink.frames.lock().unwrap(), vec!["{}", r#"{"next":"雪"}"#]);

    for _ in 0..MAX_INBOUND_BYTES / padding.len() {
        server.write_all(&padding).await.expect("oversized prefix");
    }
    assert_eq!(*sink.statuses.lock().unwrap(), vec![true]);
    server.write_all(b"x").await.expect("over-limit byte");
    wait_for(|| sink.statuses.lock().unwrap().len() == 2).await;
    assert_eq!(*sink.statuses.lock().unwrap(), vec![true, false]);
    assert_eq!(sink.frames.lock().unwrap().len(), 2);
    assert!(!relay.is_connected().await);
}

#[tokio::test]
async fn connect_fails_cleanly_when_no_engine_is_listening() {
    let relay = AhpRelay::new(&unique_engine_pipe());
    let sink = Arc::new(Collect::default());
    assert_eq!(relay.connect(sink.clone()).await, Err(AhpRelayError::Io));
    assert!(sink.statuses.lock().unwrap().is_empty());
    relay.disconnect().await;
}
