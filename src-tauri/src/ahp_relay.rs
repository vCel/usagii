//! Persistent relay between the WebView and the engine's AHP pipe (`<pipe>-ahp-v1`).
//!
//! - Owns its own connection, separate from the v1 `Supervisor` mutex, so AHP traffic (and the
//!   abort hotkey's AHP path) never queues behind a running v1 stream.
//! - Verifies the pipe server runs as the current Windows user before writing anything.
//! - A long-lived reader task forwards every inbound NDJSON line to a sink (the `main` webview
//!   via `ahp://frames`); `ahp://status` reports connect/disconnect.
//! - Outbound lines are size-capped, single-line JSON objects; the engine does full validation.
//! - Tracks which threads have a running turn from `turn.status` frames so the global abort
//!   hotkey can send `abort_turn` for each one.

use std::collections::HashSet;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, ReadHalf, WriteHalf};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

/// Engine-side endpoint suffix, matching `AHP_PIPE_SUFFIX` in the engine.
pub const AHP_PIPE_SUFFIX: &str = "-ahp-v1";
/// Webview event carrying one raw inbound AHP line.
pub const AHP_FRAMES_EVENT: &str = "ahp://frames";
/// Webview event carrying `true`/`false` connection state.
pub const AHP_STATUS_EVENT: &str = "ahp://status";
/// Largest outbound line, matching the engine's inbound frame cap.
pub const MAX_OUTBOUND_BYTES: usize = 262_144;
/// Largest inbound line (a replay burst), including any newline; anything longer closes the relay.
pub const MAX_INBOUND_BYTES: usize = 64 * 1024 * 1024;

/// Receives relay output. Implementations must not block.
pub trait AhpSink: Send + Sync + 'static {
    fn frame(&self, line: &str);
    fn status(&self, connected: bool);
}

/// Code-only relay errors; never carry frame contents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AhpRelayError {
    NotConnected,
    InvalidFrame,
    UntrustedServer,
    Io,
}

impl AhpRelayError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConnected => "ahp_not_connected",
            Self::InvalidFrame => "ahp_invalid_frame",
            Self::UntrustedServer => "ahp_untrusted_server",
            Self::Io => "ahp_io",
        }
    }
}

impl fmt::Display for AhpRelayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for AhpRelayError {}

struct Live {
    writer: WriteHalf<NamedPipeClient>,
    reader: JoinHandle<()>,
    sink: Arc<dyn AhpSink>,
}

/// Cloneable handle to the single AHP connection of this desktop process.
#[derive(Clone)]
pub struct AhpRelay {
    pipe_name: String,
    live: Arc<Mutex<Option<Live>>>,
    generation: Arc<AtomicU64>,
    running: Arc<StdMutex<HashSet<String>>>,
}

impl AhpRelay {
    /// `engine_pipe` is the v1 pipe name; the relay connects to `<engine_pipe>-ahp-v1`.
    pub fn new(engine_pipe: &str) -> Self {
        Self {
            pipe_name: format!("{engine_pipe}{AHP_PIPE_SUFFIX}"),
            live: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
            running: Arc::new(StdMutex::new(HashSet::new())),
        }
    }

    pub fn pipe_name(&self) -> &str {
        &self.pipe_name
    }

    pub async fn is_connected(&self) -> bool {
        self.live.lock().await.is_some()
    }

    /// Connects if not connected. Returns `true` when a new connection was made.
    pub async fn connect<S: AhpSink>(&self, sink: Arc<S>) -> Result<bool, AhpRelayError> {
        let mut guard = self.live.lock().await;
        if guard.is_some() {
            return Ok(false);
        }
        let client = ClientOptions::new()
            .open(&self.pipe_name)
            .map_err(|_| AhpRelayError::Io)?;
        verify_server(&client)?;
        let (read, writer) = tokio::io::split(client);
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        // Publish live status before the reader can deliver frames or reach EOF.
        sink.status(true);
        let reader = tokio::spawn(read_loop(read, sink.clone(), self.clone(), generation));
        *guard = Some(Live {
            writer,
            reader,
            sink,
        });
        Ok(true)
    }

    /// Writes one validated outbound line. A write failure drops the connection.
    pub async fn send(&self, line: &str) -> Result<(), AhpRelayError> {
        validate_outbound(line)?;
        let mut guard = self.live.lock().await;
        let live = guard.as_mut().ok_or(AhpRelayError::NotConnected)?;
        let result = async {
            live.writer.write_all(line.as_bytes()).await?;
            live.writer.write_all(b"\n").await?;
            live.writer.flush().await
        }
        .await;
        if result.is_err() {
            self.retire(&mut guard, true);
            return Err(AhpRelayError::Io);
        }
        Ok(())
    }

    /// Closes the connection (no-op when idle).
    pub async fn disconnect(&self) {
        let mut guard = self.live.lock().await;
        self.retire(&mut guard, false);
    }

    /// Threads whose last observed `turn.status` was `started`.
    pub fn running_threads(&self) -> Vec<String> {
        let mut threads: Vec<String> = self
            .running
            .lock()
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        threads.sort();
        threads
    }

    /// Sends `abort_turn` for every tracked running thread; returns how many were sent.
    pub async fn abort_running(&self) -> usize {
        let mut sent = 0;
        for frame in abort_frames(&self.running_threads()) {
            if self.send(&frame).await.is_ok() {
                sent += 1;
            }
        }
        sent
    }

    fn retire(&self, slot: &mut Option<Live>, notify: bool) {
        let Some(dead) = slot.take() else {
            return;
        };
        {
            // The reader may already have a frame in hand when aborted.
            let mut running = self.running.lock().ok();
            self.generation.fetch_add(1, Ordering::SeqCst);
            if let Some(set) = running.as_mut() {
                set.clear();
            }
        }
        dead.reader.abort();
        if notify {
            dead.sink.status(false);
        }
    }
}

#[cfg(windows)]
fn verify_server(client: &NamedPipeClient) -> Result<(), AhpRelayError> {
    use std::os::windows::io::AsRawHandle;
    crate::user::verify_pipe_server_is_current_user(client.as_raw_handle())
        .map_err(|_| AhpRelayError::UntrustedServer)
}

async fn read_loop<S: AhpSink>(
    read: ReadHalf<NamedPipeClient>,
    sink: Arc<S>,
    relay: AhpRelay,
    generation: u64,
) {
    let mut reader = BufReader::new(read);
    let mut line = String::new();
    loop {
        line.clear();
        // The extra byte distinguishes an exact-limit line from an overlong one without waiting for LF.
        let mut bounded = (&mut reader).take((MAX_INBOUND_BYTES + 1) as u64);
        match bounded.read_line(&mut line).await {
            Ok(0) | Err(_) => break,
            Ok(_) if line.len() > MAX_INBOUND_BYTES => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(mut set) = relay.running.lock() {
                    if relay.generation.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    track_running(&mut set, trimmed);
                    sink.frame(trimmed);
                }
            }
        }
    }
    let mut guard = relay.live.lock().await;
    if relay.generation.load(Ordering::SeqCst) == generation {
        relay.retire(&mut guard, true);
    }
}

/// Accepts one single-line JSON object within the size cap.
pub fn validate_outbound(line: &str) -> Result<(), AhpRelayError> {
    if line.is_empty() || line.len() > MAX_OUTBOUND_BYTES || line.contains(['\r', '\n']) {
        return Err(AhpRelayError::InvalidFrame);
    }
    match serde_json::from_str::<Value>(line) {
        Ok(Value::Object(_)) => Ok(()),
        _ => Err(AhpRelayError::InvalidFrame),
    }
}

/// Updates the running-thread set from one inbound line (envelope array or handshake reply).
pub fn track_running(running: &mut HashSet<String>, line: &str) {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return;
    };
    match value {
        Value::Array(envelopes) => {
            for envelope in envelopes {
                let payload = &envelope["payload"];
                if payload["kind"] != "turn.status" {
                    continue;
                }
                let Some(thread) = envelope["threadId"].as_str() else {
                    continue;
                };
                if payload["status"] == "started" {
                    running.insert(thread.to_string());
                } else {
                    running.remove(thread);
                }
            }
        }
        // A full reload means our view is incomplete; forget it (the v1 backstop covers it).
        Value::Object(map) if map.get("needsFullReload") == Some(&Value::Bool(true)) => {
            running.clear();
        }
        _ => {}
    }
}

/// `abort_turn` frames, one per thread, each with a fresh client action id.
pub fn abort_frames(threads: &[String]) -> Vec<String> {
    threads
        .iter()
        .map(|thread| {
            serde_json::json!({
                "type": "abort_turn",
                "threadId": thread,
                "clientActionId": new_client_action_id(),
            })
            .to_string()
        })
        .collect()
}

/// A UUID-v4-shaped id that is unique per process run. It correlates ACKs only and is not a
/// secret, so it is derived from a counter, the clock and the process's random hasher keys.
pub fn new_client_action_id() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};

    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let state = RandomState::new();
    let mut a = state.build_hasher();
    a.write_u64(count);
    a.write_u64(nanos);
    let mut b = state.build_hasher();
    b.write_u64(nanos ^ 0x9e37_79b9_7f4a_7c15);
    b.write_u64(count.rotate_left(17));
    let hi = a.finish();
    let lo = b.finish();
    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&hi.to_be_bytes());
    bytes[8..].copy_from_slice(&lo.to_be_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// Emits relay output to the trusted `main` webview only.
pub struct TauriAhpSink {
    app: tauri::AppHandle,
}

impl TauriAhpSink {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl AhpSink for TauriAhpSink {
    fn frame(&self, line: &str) {
        use tauri::Emitter;
        let _ = self.app.emit_to("main", AHP_FRAMES_EVENT, line);
    }

    fn status(&self, connected: bool) {
        use tauri::Emitter;
        let _ = self.app.emit_to("main", AHP_STATUS_EVENT, connected);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T1: &str = "11111111-1111-4111-8111-111111111111";
    const T2: &str = "22222222-2222-4222-9222-222222222222";

    #[test]
    fn outbound_frames_must_be_single_line_objects_within_the_cap() {
        assert!(validate_outbound(r#"{"type":"abort_turn"}"#).is_ok());
        for bad in [
            "",
            "[]",
            "\"x\"",
            "{\"a\":1}\n{}",
            "not json",
            "{\"a\":\"\r\"}x",
        ] {
            assert_eq!(
                validate_outbound(bad),
                Err(AhpRelayError::InvalidFrame),
                "{bad:?}"
            );
        }
        let huge = format!("{{\"p\":\"{}\"}}", "x".repeat(MAX_OUTBOUND_BYTES));
        assert_eq!(validate_outbound(&huge), Err(AhpRelayError::InvalidFrame));
    }

    #[test]
    fn running_threads_follow_turn_status_frames_and_reset_on_full_reload() {
        let mut set = HashSet::new();
        let started = format!(
            r#"[{{"serverSeq":"1","threadId":"{T1}","timestamp":1,"payload":{{"kind":"turn.status","status":"started"}}}},{{"serverSeq":"2","threadId":"{T2}","timestamp":1,"payload":{{"kind":"turn.status","status":"started"}}}}]"#
        );
        track_running(&mut set, &started);
        assert_eq!(set.len(), 2);
        let ended = format!(
            r#"[{{"serverSeq":"3","threadId":"{T1}","timestamp":1,"payload":{{"kind":"turn.status","status":"aborted","endReason":"user_abort"}}}},{{"serverSeq":"4","threadId":"{T2}","timestamp":1,"payload":{{"kind":"gate.status","gateId":"g","status":"pending"}}}}]"#
        );
        track_running(&mut set, &ended);
        assert_eq!(set.iter().collect::<Vec<_>>(), vec![T2]);
        track_running(&mut set, "not json");
        assert_eq!(set.len(), 1);
        track_running(
            &mut set,
            r#"{"connectionId":"c","currentServerSeq":"9","oldestRetainedSeq":"5","needsFullReload":true}"#,
        );
        assert!(set.is_empty());
    }

    #[test]
    fn abort_frames_are_valid_outbound_lines_with_unique_v4_ids() {
        let frames = abort_frames(&[T1.to_string(), T2.to_string()]);
        let mut ids = HashSet::new();
        for frame in &frames {
            validate_outbound(frame).expect("valid");
            let v: Value = serde_json::from_str(frame).expect("json");
            assert_eq!(v["type"], "abort_turn");
            let id = v["clientActionId"].as_str().expect("id").to_string();
            assert_eq!(id.len(), 36);
            assert_eq!(&id[14..15], "4");
            assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
            ids.insert(id);
        }
        for _ in 0..1000 {
            ids.insert(new_client_action_id());
        }
        assert_eq!(ids.len(), 1002);
    }

    #[test]
    fn error_codes_never_carry_frame_contents() {
        assert_eq!(AhpRelayError::NotConnected.to_string(), "ahp_not_connected");
        assert_eq!(
            AhpRelayError::UntrustedServer.code(),
            "ahp_untrusted_server"
        );
    }
}
