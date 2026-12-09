//! Per-user engine supervisor: attach/reattach, detach on window close, dead-pipe restart and Quit Engine drain (R3).

use serde::Serialize;
use std::ffi::OsString;
use std::fmt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

use crate::engine_link::EngineJob;
use crate::pipe::{PipeClient, PipeError};

/// Tauri event emitted to `"main"` whenever the engine pushes a live GenUI patch frame.
pub const GENUI_FRAME_EVENT: &str = "usagii:genui-frame";

/// Tauri event emitted to `"main"` (empty payload) when the supervisor re-establishes an engine
/// connection after losing one (pipe error, engine crash/restart, Quit Engine). Never emitted for
/// the first attach or a reattach after a clean window-close detach. The UI reloads engine-owned
/// state (e.g. subagent runs) on it because pushes sent while disconnected were lost.
pub const ENGINE_RECONNECTED_EVENT: &str = "usagii:engine-reconnected";

fn is_unsolicited_push_kind(kind: &str) -> bool {
    kind == "ui_spec_patch" || kind == "queue.updated" || kind == "subagent.update"
}

/// Rejects webview-originated frames whose kind only engine-side callers may send
/// (`subagent.spawn` is reserved for the MCP spawn bridge, which talks to the engine pipe directly).
fn reject_webview_forbidden(raw_json: &str) -> Result<(), SupervisorError> {
    let env = crate::protocol::parse_envelope(raw_json)
        .map_err(|e| SupervisorError::Pipe(PipeError::Protocol(e)))?;
    if crate::protocol::is_webview_forbidden_request(&env.kind) {
        return Err(SupervisorError::Pipe(PipeError::Protocol(
            crate::protocol::ProtocolError::Malformed(format!(
                "{} cannot be sent from the shell",
                env.kind
            )),
        )));
    }
    Ok(())
}

/// Summary returned when the supervisor attaches to or starts the engine.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedInfo {
    pub pid: u32,
    pub engine_version: String,
    pub reattached: bool,
    pub pipe_name: String,
}

/// How the supervisor launches the engine binary when no engine is running.
#[derive(Debug, Clone)]
pub struct EngineSpawnConfig {
    pub program: PathBuf,
    pub base_args: Vec<String>,
    pub expected_build_stamp: Option<&'static str>,
    /// Set when the program could not be located; spawning then fails with this reason.
    pub resolve_error: Option<String>,
}

/// Returned when no bun runtime can be located for the dev-mode engine fallback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BunNotFound;

impl fmt::Display for BunNotFound {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(
            "bun not found: set USAGII_BUN_PATH, or put bun.exe on PATH (checked PATH, npm shim node_modules\\bun\\bin\\bun.exe, %USERPROFILE%\\.bun\\bin\\bun.exe)",
        )
    }
}

impl std::error::Error for BunNotFound {}

/// Locates the bun runtime for the dev-mode engine fallback. Search order: `USAGII_BUN_PATH`,
/// `bun.exe` in each `PATH` directory, the npm-shim package `node_modules\bun\bin\bun.exe`
/// beside a `bun.cmd`/`bun` shim on `PATH`, then `%USERPROFILE%\.bun\bin\bun.exe`. Environment
/// and file checks are injected so the order is testable without touching the real machine.
pub fn resolve_bun_program(
    env_get: impl Fn(&str) -> Option<OsString>,
    is_file: impl Fn(&Path) -> bool,
) -> Result<PathBuf, BunNotFound> {
    if let Some(explicit) =
        crate::env_compat::env_with_legacy_fallback("USAGII_BUN_PATH", &env_get).map(PathBuf::from)
    {
        if is_file(&explicit) {
            return Ok(explicit);
        }
    }
    let path_dirs: Vec<PathBuf> = env_get("PATH")
        .map(|raw| std::env::split_paths(&raw).collect())
        .unwrap_or_default();
    let exe_names: &[&str] = if cfg!(windows) {
        &["bun.exe"]
    } else {
        &["bun.exe", "bun"]
    };
    for dir in &path_dirs {
        for name in exe_names {
            let candidate = dir.join(name);
            if is_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    for dir in &path_dirs {
        let has_shim = ["bun.cmd", "bun"]
            .iter()
            .any(|shim| is_file(&dir.join(shim)));
        if has_shim {
            let candidate = dir
                .join("node_modules")
                .join("bun")
                .join("bin")
                .join("bun.exe");
            if is_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    if let Some(profile) = env_get("USERPROFILE") {
        let candidate = PathBuf::from(profile)
            .join(".bun")
            .join("bin")
            .join("bun.exe");
        if is_file(&candidate) {
            return Ok(candidate);
        }
    }
    Err(BunNotFound)
}

#[derive(Debug, PartialEq, Eq)]
enum AttachDecision {
    Reattach,
    Restart,
}

fn decide_attach(expected: Option<&str>, reported: Option<&str>) -> AttachDecision {
    match expected {
        None | Some("" | "dev") => AttachDecision::Reattach,
        Some(stamp) if Some(stamp) == reported => AttachDecision::Reattach,
        Some(_) => AttachDecision::Restart,
    }
}

struct EngineHello {
    pid: u32,
    version: String,
    build_stamp: Option<String>,
}

/// Errors returned by supervisor lifecycle operations.
#[derive(Debug)]
pub enum SupervisorError {
    Pipe(PipeError),
    Spawn(String),
    Handshake(String),
    Timeout(String),
}

impl fmt::Display for SupervisorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Pipe(e) => write!(f, "supervisor pipe error: {e}"),
            Self::Spawn(s) => write!(f, "supervisor spawn error: {s}"),
            Self::Handshake(s) => write!(f, "supervisor handshake error: {s}"),
            Self::Timeout(s) => write!(f, "supervisor timeout: {s}"),
        }
    }
}

impl std::error::Error for SupervisorError {}

impl From<PipeError> for SupervisorError {
    fn from(value: PipeError) -> Self {
        Self::Pipe(value)
    }
}

struct ConnectionState {
    client: Option<PipeClient>,
    /// When true, the first successful `attach_or_start` replaces any already-running engine
    /// instead of reattaching (used in debug dev builds running live workspace TypeScript via
    /// Bun), then clears this flag so subsequent attaches reattach to the healthy engine.
    force_fresh_pending: bool,
}

type PushSink = Arc<dyn Fn(String) + Send + Sync>;
type ReconnectSink = Arc<dyn Fn() + Send + Sync>;

/// Remembers whether the engine connection was lost since it was last established, so the next
/// successful connection can be reported as a reconnect exactly once.
#[derive(Debug, Default)]
struct ReconnectTracker {
    lost: AtomicBool,
}

impl ReconnectTracker {
    fn mark_lost(&self) {
        self.lost.store(true, Ordering::SeqCst);
    }

    /// True when this establishment follows a loss; clears the loss so it reports once.
    fn take_reconnected(&self) -> bool {
        self.lost.swap(false, Ordering::SeqCst)
    }
}

/// Manages one per-user Usagii engine over a Windows named pipe.
#[derive(Clone)]
pub struct Supervisor {
    pipe_name: String,
    lock_name: String,
    /// Pre-rename (`uraura`) engine mutex; when it exists at spawn time a legacy engine is live.
    legacy_lock_name: Option<String>,
    spawn: EngineSpawnConfig,
    state: Arc<Mutex<ConnectionState>>,
    push_sink: Arc<std::sync::Mutex<Option<PushSink>>>,
    reconnect_sink: Arc<std::sync::Mutex<Option<ReconnectSink>>>,
    reconnect: Arc<ReconnectTracker>,
    push_listener_gen: Arc<AtomicU64>,
    push_listener_abort: Arc<std::sync::Mutex<Option<tokio::task::AbortHandle>>>,
    /// Kill-on-close job tying every attached engine to this shell process ("no shell = no engine").
    job: Arc<Option<EngineJob>>,
    /// PID of the engine currently attached (0 = none).
    engine_pid: Arc<AtomicU32>,
    /// Set while the shell itself is stopping the engine, so the watchdog does not treat it as a crash.
    expected_exit: Arc<AtomicBool>,
}

impl Supervisor {
    pub fn new(pipe_name: String, lock_name: String, spawn: EngineSpawnConfig) -> Self {
        let job = match EngineJob::new() {
            Ok(job) => Some(job),
            Err(err) => {
                eprintln!("usagii: engine lifetime job unavailable: {err}");
                None
            }
        };
        Self {
            pipe_name,
            lock_name,
            legacy_lock_name: None,
            spawn,
            state: Arc::new(Mutex::new(ConnectionState {
                client: None,
                force_fresh_pending: false,
            })),
            push_sink: Arc::new(std::sync::Mutex::new(None)),
            reconnect_sink: Arc::new(std::sync::Mutex::new(None)),
            reconnect: Arc::new(ReconnectTracker::default()),
            push_listener_gen: Arc::new(AtomicU64::new(0)),
            push_listener_abort: Arc::new(std::sync::Mutex::new(None)),
            job: Arc::new(job),
            engine_pid: Arc::new(AtomicU32::new(0)),
            expected_exit: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Forces the first successful `attach_or_start` to restart any already-running engine instead
    /// of reattaching. Enabled in debug dev builds that run live workspace source via Bun so stale
    /// engines are never silently reused across branch switches or engine edits; subsequent
    /// attaches reattach normally once the fresh engine is running.
    pub fn with_force_fresh_on_start(mut self, force: bool) -> Self {
        if let Some(m) = Arc::get_mut(&mut self.state) {
            m.get_mut().force_fresh_pending = force;
        } else {
            self.state = Arc::new(Mutex::new(ConnectionState {
                client: None,
                force_fresh_pending: force,
            }));
        }
        self
    }

    /// Sets the pre-rename (`uraura`) engine mutex name checked before each spawn. When that
    /// mutex exists, the spawned engine gets `USAGII_LEGACY_ENGINE_RUNNING=1` so it skips the
    /// legacy profile-DB migration while the old engine may still be writing to it.
    pub fn with_legacy_lock_name(mut self, legacy_lock_name: String) -> Self {
        self.legacy_lock_name = Some(legacy_lock_name);
        self
    }

    /// True when the configured legacy engine mutex currently exists.
    fn legacy_engine_running(&self) -> bool {
        self.legacy_lock_name
            .as_deref()
            .is_some_and(crate::user::named_mutex_exists)
    }

    /// PID of the attached engine, or `None` before the first successful attach.
    pub fn engine_pid(&self) -> Option<u32> {
        match self.engine_pid.load(Ordering::SeqCst) {
            0 => None,
            pid => Some(pid),
        }
    }

    /// True when the last engine exit was initiated by the shell (quit, stale restart).
    pub fn exit_was_expected(&self) -> bool {
        self.expected_exit.load(Ordering::SeqCst)
    }

    /// Records the attached engine and binds it to the shell's lifetime job.
    fn bind_engine(&self, pid: u32) {
        self.engine_pid.store(pid, Ordering::SeqCst);
        self.expected_exit.store(false, Ordering::SeqCst);
        if let Some(job) = self.job.as_ref() {
            if let Err(err) = job.bind(pid) {
                eprintln!("usagii: could not bind engine {pid} to shell lifetime: {err}");
            }
        }
    }

    pub fn set_push_sink(&self, sink: PushSink) {
        if let Ok(mut guard) = self.push_sink.lock() {
            *guard = Some(sink);
        }
    }

    /// Installs the callback run once per re-established connection (see `ENGINE_RECONNECTED_EVENT`).
    pub fn set_reconnect_sink(&self, sink: ReconnectSink) {
        if let Ok(mut guard) = self.reconnect_sink.lock() {
            *guard = Some(sink);
        }
    }

    /// Drops the request client after a pipe failure and records the loss.
    fn drop_client_after_loss(&self, state: &mut ConnectionState) {
        state.client = None;
        self.reconnect.mark_lost();
    }

    /// Stores a freshly established request client; after a loss, restarts the push listener
    /// (it exits with the old pipe) and notifies the reconnect sink.
    fn install_client(&self, state: &mut ConnectionState, client: PipeClient) {
        state.client = Some(client);
        if !self.reconnect.take_reconnected() {
            return;
        }
        self.spawn_genui_listener(true);
        let sink = self
            .reconnect_sink
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned());
        if let Some(cb) = sink {
            cb();
        }
    }

    fn emit_push(&self, line: String) {
        let sink = self
            .push_sink
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned());
        if let Some(cb) = sink {
            cb(line);
        }
    }

    /// Starts a background pipe reader that relays live engine push broadcasts (`ui_spec_patch`,
    /// `queue.updated`, `subagent.update`). Idempotent while an existing listener is running.
    pub fn start_genui_listener(&self) {
        self.spawn_genui_listener(false);
    }

    fn spawn_genui_listener(&self, force_restart: bool) {
        let my_gen = {
            let Ok(mut guard) = self.push_listener_abort.lock() else {
                return;
            };
            if !force_restart {
                if let Some(handle) = guard.as_ref() {
                    if !handle.is_finished() {
                        return;
                    }
                }
            } else if let Some(prev) = guard.take() {
                prev.abort();
            }
            let my_gen = self.push_listener_gen.fetch_add(1, Ordering::SeqCst) + 1;
            let sup = self.clone();
            let join = tokio::spawn(async move {
                let mut lost = false;
                let mut connected = None;
                for attempt in 0..3 {
                    match sup.try_connect_and_hello().await {
                        Ok(pair) => {
                            connected = Some(pair);
                            break;
                        }
                        Err(_) if attempt < 2 => {
                            tokio::time::sleep(Duration::from_millis(100)).await;
                        }
                        Err(_) => break,
                    }
                }
                if let Some((mut client, hello)) = connected {
                    if sup.require_compatible(&hello).is_ok() {
                        while let Ok(Some((line, env))) = client.read_line().await {
                            if is_unsolicited_push_kind(&env.kind) {
                                sup.emit_push(line);
                            }
                        }
                        // The push pipe only ends when the engine goes away.
                        lost = true;
                    }
                }
                // Only clear state / record loss if this task is still the current generation;
                // a superseded listener unwinding after reconnect must not clobber the new one.
                if sup.push_listener_gen.load(Ordering::SeqCst) == my_gen {
                    if let Ok(mut abort_guard) = sup.push_listener_abort.lock() {
                        *abort_guard = None;
                    }
                    if lost {
                        sup.reconnect.mark_lost();
                    }
                }
            });
            *guard = Some(join.abort_handle());
            my_gen
        };
        let _ = my_gen;
    }

    pub fn pipe_name(&self) -> &str {
        &self.pipe_name
    }

    /// Attaches to a compatible engine, or spawns one detached after quitting any stale engine.
    pub async fn attach_or_start(&self) -> Result<AttachedInfo, SupervisorError> {
        let mut guard = self.state.lock().await;
        let force_fresh = guard.force_fresh_pending;
        if let Ok((client, hello)) = self.try_connect_and_hello().await {
            if !force_fresh && self.attach_decision(&hello) == AttachDecision::Reattach {
                self.install_client(&mut guard, client);
                self.bind_engine(hello.pid);
                return Ok(self.attached_info(hello, true));
            }
            eprintln!(
                "usagii: restarting {} engine (expected build stamp {:?}; reported stamp {})",
                if force_fresh { "existing dev" } else { "stale" },
                self.spawn.expected_build_stamp,
                if hello.build_stamp.is_some() {
                    "differs"
                } else {
                    "missing"
                },
            );
            guard.client = None;
            self.expected_exit.store(true, Ordering::SeqCst);
            Self::quit_connected_engine(client, 2_000).await?;
        }

        guard.client = None;
        self.spawn_detached()?;

        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            if let Ok((client, hello)) = self.try_connect_and_hello().await {
                self.require_compatible(&hello)?;
                guard.force_fresh_pending = false;
                self.install_client(&mut guard, client);
                self.bind_engine(hello.pid);
                return Ok(self.attached_info(hello, false));
            }
            if Instant::now() >= deadline {
                return Err(SupervisorError::Timeout(format!(
                    "engine did not listen on {} within 8s",
                    self.pipe_name
                )));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn attached_info(&self, hello: EngineHello, reattached: bool) -> AttachedInfo {
        AttachedInfo {
            pid: hello.pid,
            engine_version: hello.version,
            reattached,
            pipe_name: self.pipe_name.clone(),
        }
    }

    fn attach_decision(&self, hello: &EngineHello) -> AttachDecision {
        decide_attach(
            self.spawn.expected_build_stamp,
            hello.build_stamp.as_deref(),
        )
    }

    fn require_compatible(&self, hello: &EngineHello) -> Result<(), SupervisorError> {
        if self.attach_decision(hello) == AttachDecision::Restart {
            return Err(SupervisorError::Handshake(
                "connected engine does not match the expected build stamp".to_string(),
            ));
        }
        Ok(())
    }

    /// Drops the client pipe handle without stopping the engine (called on window close).
    pub async fn detach(&self) {
        let mut guard = self.state.lock().await;
        guard.client = None;
    }

    /// Sends one R4-validated JSON frame to the engine and reads one R4-validated reply frame.
    pub async fn request_frame(&self, raw_json: &str) -> Result<String, SupervisorError> {
        reject_webview_forbidden(raw_json)?;
        let mut guard = self.state.lock().await;
        if guard.client.is_none() {
            let (client, hello) = self.try_connect_and_hello().await?;
            self.require_compatible(&hello)?;
            self.install_client(&mut guard, client);
        }
        let client = guard
            .client
            .as_mut()
            .ok_or(SupervisorError::Pipe(PipeError::Closed))?;
        if let Err(err) = client.send_line(raw_json).await {
            self.drop_client_after_loss(&mut guard);
            return Err(SupervisorError::Pipe(err));
        }
        loop {
            match client.read_line().await {
                Ok(Some((line, env))) if is_unsolicited_push_kind(&env.kind) => {
                    self.emit_push(line);
                    continue;
                }
                Ok(Some((line, _env))) => return Ok(line),
                Ok(None) => {
                    self.drop_client_after_loss(&mut guard);
                    return Err(SupervisorError::Pipe(PipeError::Closed));
                }
                Err(err) => {
                    self.drop_client_after_loss(&mut guard);
                    return Err(SupervisorError::Pipe(err));
                }
            }
        }
    }

    /// Sends a stream-starting frame and collects all messages until `stream.settled` or `error`.
    pub async fn run_stream_frames(&self, raw_json: &str) -> Result<Vec<String>, SupervisorError> {
        reject_webview_forbidden(raw_json)?;
        let mut guard = self.state.lock().await;
        if guard.client.is_none() {
            let (client, hello) = self.try_connect_and_hello().await?;
            self.require_compatible(&hello)?;
            self.install_client(&mut guard, client);
        }
        let client = guard
            .client
            .as_mut()
            .ok_or(SupervisorError::Pipe(PipeError::Closed))?;
        if let Err(err) = client.send_line(raw_json).await {
            self.drop_client_after_loss(&mut guard);
            return Err(SupervisorError::Pipe(err));
        }
        let mut frames = Vec::new();
        loop {
            match client.read_line().await {
                Ok(Some((line, env))) => {
                    if is_unsolicited_push_kind(&env.kind) {
                        self.emit_push(line);
                        continue;
                    }
                    let done = env.kind == "stream.settled" || env.kind == "error";
                    frames.push(line);
                    if done {
                        return Ok(frames);
                    }
                }
                // Stream ended without settling: report the partial frames as before, but the
                // pipe is gone, so the next request must reconnect.
                Ok(None) => {
                    self.drop_client_after_loss(&mut guard);
                    return Ok(frames);
                }
                Err(err) => {
                    self.drop_client_after_loss(&mut guard);
                    return Err(SupervisorError::Pipe(err));
                }
            }
        }
    }

    /// Explicit Quit Engine: sends `engine.quit`, waits for the process, force-kills on timeout.
    pub async fn quit_engine(&self, drain_timeout_ms: u64) -> Result<(), SupervisorError> {
        let mut guard = self.state.lock().await;
        self.expected_exit.store(true, Ordering::SeqCst);
        // A later attach brings up a fresh engine, so it counts as a reconnect.
        self.reconnect.mark_lost();

        let client = match guard.client.take() {
            Some(c) => c,
            None => match PipeClient::connect(&self.pipe_name) {
                Ok(c) => c,
                Err(_) => return Ok(()),
            },
        };

        Self::quit_connected_engine(client, drain_timeout_ms).await
    }

    async fn quit_connected_engine(
        mut client: PipeClient,
        drain_timeout_ms: u64,
    ) -> Result<(), SupervisorError> {
        let pid = client.server_pid()?;
        // Hold a process handle from before quit through the wait/kill. Pipe closure alone
        // doesn't mean the engine has released its single-instance lock or closed the DB.
        // SAFETY: A non-null OpenProcess result is a newly owned handle.
        let process = unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid);
            if handle.is_null() {
                return Err(PipeError::from(std::io::Error::last_os_error()).into());
            }
            OwnedHandle::from_raw_handle(handle)
        };
        let quit_msg = format!(
            r#"{{"v":1,"id":"quit-1","type":"engine.quit","payload":{{"drainTimeoutMs":{drain_timeout_ms}}}}}"#
        );
        let _ = tokio::time::timeout(Duration::from_millis(500), async {
            client.send_line(&quit_msg).await?;
            client.read_line().await
        })
        .await;
        // The engine needs the client handle closed to shut down cleanly.
        drop(client);

        tokio::task::spawn_blocking(move || wait_for_engine_exit(process, drain_timeout_ms))
            .await
            .map_err(|err| SupervisorError::Timeout(format!("engine exit wait failed: {err}")))?
    }

    async fn try_connect_and_hello(&self) -> Result<(PipeClient, EngineHello), SupervisorError> {
        let mut client = PipeClient::connect(&self.pipe_name)?;
        let hello = r#"{"v":1,"id":"sup-hello","type":"hello","payload":{"client":"shell"}}"#;
        client.send_line(hello).await?;
        let env = loop {
            let Some((line, env)) = client.read_line().await? else {
                return Err(SupervisorError::Handshake(
                    "engine closed pipe before hello.ack".to_string(),
                ));
            };
            if is_unsolicited_push_kind(&env.kind) {
                self.emit_push(line);
                continue;
            }
            break env;
        };
        if env.kind != "hello.ack" {
            return Err(SupervisorError::Handshake(format!(
                "expected hello.ack, got {}",
                env.kind
            )));
        }
        let pid = env
            .payload
            .get("pid")
            .and_then(|v| v.as_u64())
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| SupervisorError::Handshake("hello.ack missing valid pid".to_string()))?;
        let version = env
            .payload
            .get("engineVersion")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string();
        let build_stamp = env
            .payload
            .get("buildStamp")
            .and_then(|v| v.as_str())
            .map(str::to_owned);
        Ok((
            client,
            EngineHello {
                pid,
                version,
                build_stamp,
            },
        ))
    }

    fn spawn_detached(&self) -> Result<(), SupervisorError> {
        if let Some(reason) = &self.spawn.resolve_error {
            return Err(SupervisorError::Spawn(reason.clone()));
        }
        let mut cmd = Command::new(&self.spawn.program);
        cmd.args(&self.spawn.base_args)
            .args(["--pipe", &self.pipe_name, "--lock", &self.lock_name])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());

        if self.legacy_engine_running() {
            eprintln!(
                "usagii: a legacy uraura engine is still running; the new engine will skip legacy profile migration"
            );
            cmd.env(crate::env_compat::LEGACY_ENGINE_RUNNING_ENV, "1");
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
        }

        let child = cmd.spawn().map_err(|err| {
            SupervisorError::Spawn(format!(
                "failed to spawn {}: {err}",
                self.spawn.program.display()
            ))
        })?;
        // Bind immediately on spawn so the kill-on-close Job Object terminates the Bun/engine
        // process with Tauri even if Tauri exits before handshake completes.
        self.bind_engine(child.id());
        Ok(())
    }
}

fn wait_for_engine_exit(
    process: OwnedHandle,
    drain_timeout_ms: u64,
) -> Result<(), SupervisorError> {
    let wait_ms = drain_timeout_ms
        .saturating_add(1_000)
        .min(u64::from(u32::MAX - 1)) as u32;
    let handle = process.as_raw_handle();
    // SAFETY: The process handle remains owned and valid throughout the wait and fallback.
    unsafe {
        match WaitForSingleObject(handle, wait_ms) {
            WAIT_OBJECT_0 => return Ok(()),
            WAIT_TIMEOUT => {}
            _ => return Err(PipeError::from(std::io::Error::last_os_error()).into()),
        }
        if TerminateProcess(handle, 1) == 0 {
            let err = std::io::Error::last_os_error();
            if WaitForSingleObject(handle, 0) != WAIT_OBJECT_0 {
                return Err(PipeError::from(err).into());
            }
        }
        match WaitForSingleObject(handle, 5_000) {
            WAIT_OBJECT_0 => Ok(()),
            WAIT_TIMEOUT => Err(SupervisorError::Timeout(
                "engine still running after termination".to_string(),
            )),
            _ => Err(PipeError::from(std::io::Error::last_os_error()).into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn webview_frames_cannot_spawn_subagents() {
        let spawn = r#"{"v":1,"id":"m1","type":"subagent.spawn","payload":{}}"#;
        assert!(reject_webview_forbidden(spawn).is_err());
        let abort = r#"{"v":1,"id":"m2","type":"abort.all","payload":{}}"#;
        assert!(reject_webview_forbidden(abort).is_ok());
        let list = r#"{"v":1,"id":"m3","type":"subagent.list","payload":{"threadId":"t"}}"#;
        assert!(reject_webview_forbidden(list).is_ok());
    }

    #[test]
    fn reconnect_is_reported_once_and_only_after_a_loss() {
        let tracker = ReconnectTracker::default();
        assert!(
            !tracker.take_reconnected(),
            "first attach is not a reconnect"
        );
        tracker.mark_lost();
        tracker.mark_lost();
        assert!(
            tracker.take_reconnected(),
            "first connection after a loss reconnects"
        );
        assert!(!tracker.take_reconnected(), "a reconnect is reported once");
    }

    #[test]
    fn build_stamp_controls_whether_to_reattach() {
        for expected in [None, Some(""), Some("dev")] {
            for reported in [None, Some("dev"), Some("build-1")] {
                assert_eq!(decide_attach(expected, reported), AttachDecision::Reattach);
            }
        }
        assert_eq!(
            decide_attach(Some("build-1"), Some("build-1")),
            AttachDecision::Reattach
        );
        for reported in [None, Some("dev"), Some("build-0")] {
            assert_eq!(
                decide_attach(Some("build-1"), reported),
                AttachDecision::Restart
            );
        }
    }

    struct ScratchDir(PathBuf);

    impl ScratchDir {
        fn new(tag: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "usagii-bun-resolve-{tag}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create scratch dir");
            Self(path)
        }

        fn file(&self, relative: &str) -> PathBuf {
            let path = self.0.join(relative);
            fs::create_dir_all(path.parent().expect("parent")).expect("create parent");
            fs::write(&path, b"").expect("write marker file");
            path
        }

        fn dir(&self, relative: &str) -> PathBuf {
            self.0.join(relative)
        }
    }

    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn resolve_with(env: &[(&str, OsString)]) -> Result<PathBuf, BunNotFound> {
        resolve_bun_program(
            |key| env.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone()),
            |path| path.is_file(),
        )
    }

    fn path_var(dirs: &[PathBuf]) -> OsString {
        std::env::join_paths(dirs).expect("join PATH entries")
    }

    #[test]
    fn bun_resolves_explicit_env_path_first() {
        let scratch = ScratchDir::new("env");
        let explicit = scratch.file("custom/bun.exe");
        scratch.file("path/bun.exe");
        let resolved = resolve_with(&[
            ("USAGII_BUN_PATH", explicit.clone().into_os_string()),
            ("PATH", path_var(&[scratch.dir("path")])),
        ]);
        assert_eq!(resolved, Ok(explicit));
    }

    #[test]
    fn bun_accepts_legacy_uraura_env_path_when_new_is_unset() {
        let scratch = ScratchDir::new("env-legacy");
        let legacy = scratch.file("legacy/bun.exe");
        scratch.file("path/bun.exe");
        let resolved = resolve_with(&[
            ("URAURA_BUN_PATH", legacy.clone().into_os_string()),
            ("PATH", path_var(&[scratch.dir("path")])),
        ]);
        assert_eq!(resolved, Ok(legacy));
    }

    #[test]
    fn bun_env_path_missing_file_falls_through_to_path() {
        let scratch = ScratchDir::new("env-missing");
        let on_path = scratch.file("path/bun.exe");
        let resolved = resolve_with(&[
            (
                "USAGII_BUN_PATH",
                scratch.dir("nope/bun.exe").into_os_string(),
            ),
            ("PATH", path_var(&[scratch.dir("path")])),
        ]);
        assert_eq!(resolved, Ok(on_path));
    }

    #[test]
    fn bun_resolves_bun_exe_on_path() {
        let scratch = ScratchDir::new("path-exe");
        let on_path = scratch.file("bin/bun.exe");
        let resolved = resolve_with(&[("PATH", path_var(&[scratch.dir("bin")]))]);
        assert_eq!(resolved, Ok(on_path));
    }

    #[test]
    fn bun_path_exe_beats_npm_shim() {
        let scratch = ScratchDir::new("path-order");
        let exe = scratch.file("exe/bun.exe");
        scratch.file("shim/bun.cmd");
        scratch.file("shim/node_modules/bun/bin/bun.exe");
        let resolved =
            resolve_with(&[("PATH", path_var(&[scratch.dir("shim"), scratch.dir("exe")]))]);
        assert_eq!(resolved, Ok(exe));
    }

    #[test]
    fn bun_resolves_npm_shim_package_beside_cmd_shim() {
        let scratch = ScratchDir::new("shim-cmd");
        let package_exe = scratch.file("npm/node_modules/bun/bin/bun.exe");
        scratch.file("npm/bun.cmd");
        let resolved = resolve_with(&[("PATH", path_var(&[scratch.dir("npm")]))]);
        assert_eq!(resolved, Ok(package_exe));
    }

    #[test]
    fn bun_resolves_npm_shim_package_beside_sh_shim() {
        let scratch = ScratchDir::new("shim-sh");
        let package_exe = scratch.file("npm/node_modules/bun/bin/bun.exe");
        scratch.file("npm/bun");
        let resolved = resolve_with(&[("PATH", path_var(&[scratch.dir("npm")]))]);
        assert_eq!(resolved, Ok(package_exe));
    }

    #[test]
    fn bun_resolves_userprofile_install_last() {
        let scratch = ScratchDir::new("profile");
        let profile_exe = scratch.file("home/.bun/bin/bun.exe");
        let resolved = resolve_with(&[
            ("PATH", path_var(&[scratch.dir("empty")])),
            ("USERPROFILE", scratch.dir("home").into_os_string()),
        ]);
        assert_eq!(resolved, Ok(profile_exe));
    }

    #[test]
    fn bun_not_found_error_lists_every_location_checked() {
        let scratch = ScratchDir::new("missing");
        let err = resolve_with(&[
            (
                "USAGII_BUN_PATH",
                scratch.dir("nope/bun.exe").into_os_string(),
            ),
            ("PATH", path_var(&[scratch.dir("empty")])),
            ("USERPROFILE", scratch.dir("home").into_os_string()),
        ])
        .expect_err("no bun installed");
        assert_eq!(err, BunNotFound);
        assert_eq!(
            err.to_string(),
            "bun not found: set USAGII_BUN_PATH, or put bun.exe on PATH (checked PATH, npm shim node_modules\\bun\\bin\\bun.exe, %USERPROFILE%\\.bun\\bin\\bun.exe)"
        );
    }

    #[test]
    fn unsolicited_push_kind_matches_genui_spec_patch_and_queue_updated() {
        assert!(is_unsolicited_push_kind("ui_spec_patch"));
        assert!(is_unsolicited_push_kind("queue.updated"));
        assert!(is_unsolicited_push_kind("subagent.update"));
        assert!(!is_unsolicited_push_kind("ui_action_result"));
        assert!(!is_unsolicited_push_kind("thread.snapshot"));
        assert!(!is_unsolicited_push_kind("turn.display"));
    }

    #[cfg(not(windows))]
    #[test]
    fn bun_resolves_extensionless_bun_on_path_off_windows() {
        let scratch = ScratchDir::new("posix");
        let on_path = scratch.file("bin/bun");
        let resolved = resolve_with(&[("PATH", path_var(&[scratch.dir("bin")]))]);
        assert_eq!(resolved, Ok(on_path));
    }
}
