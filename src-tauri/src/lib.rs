//! Usagii desktop shell (Tauri v2 host).

pub mod ahp_relay;
pub mod engine_link;
pub mod env_compat;
pub mod hotkey;
pub mod legacy_migration;
pub mod native_key_prompt;
pub mod pipe;
pub mod platform;
pub mod preview;
pub mod preview_broker;
pub mod preview_com;
pub mod preview_devtools_dock;
pub mod preview_events;
pub mod preview_tabs;
pub mod private_key;
pub mod protocol;
pub mod provider_keys;
pub mod supervisor;
pub mod user;
pub mod webview2_bridge;

use std::path::PathBuf;
use tauri::{Manager, State, WindowEvent};

use crate::supervisor::{resolve_bun_program, AttachedInfo, EngineSpawnConfig, Supervisor};

fn dev_profile_db_args() -> Vec<String> {
    if !cfg!(debug_assertions) {
        return Vec::new();
    }
    match std::env::var("USAGII_PROFILE_DB") {
        Ok(path) if !path.trim().is_empty() => vec!["--profile-db".to_string(), path],
        _ => Vec::new(),
    }
}

/// Resolves how to launch the engine and whether startup should force-restart any existing
/// engine (`true` in debug builds running live workspace TypeScript via Bun).
fn resolve_engine_spawn() -> (EngineSpawnConfig, bool) {
    let extra_args = dev_profile_db_args();
    let expected_build_stamp = option_env!("USAGII_ENGINE_BUILD_STAMP");
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));

    // In debug builds (`tauri dev`), prefer running live workspace TypeScript directly via Bun
    // so every launch runs the up-to-date engine source (never a stale precompiled sidecar).
    // Set `USAGII_USE_COMPILED_ENGINE=1` to opt into testing a compiled sidecar in debug mode.
    let use_compiled_in_dev = std::env::var("USAGII_USE_COMPILED_ENGINE")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    if cfg!(debug_assertions) && !use_compiled_in_dev {
        let entry = manifest_dir
            .parent()
            .unwrap_or(&manifest_dir)
            .join("packages")
            .join("engine")
            .join("src")
            .join("main.ts");
        if entry.is_file() {
            let mut base_args = vec![entry.to_string_lossy().into_owned()];
            base_args.extend(extra_args);
            let cfg = match resolve_bun_program(|key| std::env::var_os(key), |path| path.is_file())
            {
                Ok(program) => EngineSpawnConfig {
                    program,
                    base_args,
                    expected_build_stamp: None,
                    resolve_error: None,
                },
                Err(missing) => EngineSpawnConfig {
                    program: PathBuf::new(),
                    base_args,
                    expected_build_stamp: None,
                    resolve_error: Some(missing.to_string()),
                },
            };
            return (cfg, true);
        }
    }

    // Tauri externalBin places `usagii-engine.exe` next to the packaged app.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("usagii-engine.exe");
            if sibling.exists() {
                return (
                    EngineSpawnConfig {
                        program: sibling,
                        base_args: extra_args,
                        expected_build_stamp,
                        resolve_error: None,
                    },
                    false,
                );
            }
            let sidecar_dev = dir
                .join("binaries")
                .join("usagii-engine-x86_64-pc-windows-msvc.exe");
            if sidecar_dev.exists() {
                return (
                    EngineSpawnConfig {
                        program: sidecar_dev,
                        base_args: extra_args,
                        expected_build_stamp,
                        resolve_error: None,
                    },
                    false,
                );
            }
        }
    }
    let compiled = manifest_dir
        .join("binaries")
        .join("usagii-engine-x86_64-pc-windows-msvc.exe");
    if compiled.exists() {
        return (
            EngineSpawnConfig {
                program: compiled,
                base_args: extra_args,
                expected_build_stamp,
                resolve_error: None,
            },
            false,
        );
    }
    let entry = manifest_dir
        .parent()
        .unwrap_or(&manifest_dir)
        .join("packages")
        .join("engine")
        .join("src")
        .join("main.ts");
    let mut base_args = vec![entry.to_string_lossy().into_owned()];
    base_args.extend(extra_args);
    let cfg = match resolve_bun_program(|key| std::env::var_os(key), |path| path.is_file()) {
        Ok(program) => EngineSpawnConfig {
            program,
            base_args,
            expected_build_stamp: None,
            resolve_error: None,
        },
        Err(missing) => EngineSpawnConfig {
            program: PathBuf::new(),
            base_args,
            expected_build_stamp: None,
            resolve_error: Some(missing.to_string()),
        },
    };
    (cfg, cfg!(debug_assertions))
}

/// Tauri event emitted to `"main"` with the engine link state: `"reconnecting"` or `"online"`.
pub const ENGINE_STATUS_EVENT: &str = "usagii:engine-status";
/// Engine (re)start attempts before the shell gives up and quits ("no engine = no shell").
const ENGINE_START_ATTEMPTS: u32 = 3;
/// Maximum unexpected engine restarts allowed within `WATCHDOG_RESTART_WINDOW` before quitting.
const WATCHDOG_MAX_RESTARTS: usize = 5;
const WATCHDOG_RESTART_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

/// Tracks the current engine link state so a newly mounted or reloaded UI can query it and never
/// remain stuck behind a missed `"online"` event.
#[derive(Default)]
struct EngineStatusState {
    reconnecting: std::sync::atomic::AtomicBool,
}

impl EngineStatusState {
    fn set_reconnecting(&self, reconnecting: bool) {
        self.reconnecting
            .store(reconnecting, std::sync::atomic::Ordering::SeqCst);
    }

    fn as_str(&self) -> &'static str {
        if self.reconnecting.load(std::sync::atomic::Ordering::SeqCst) {
            "reconnecting"
        } else {
            "online"
        }
    }
}

#[tauri::command]
fn engine_link_status(state: State<'_, EngineStatusState>) -> &'static str {
    state.as_str()
}

/// Window reveal gate: the shell is shown only once the engine is attached AND the UI painted.
#[derive(Default)]
struct ShellGate {
    engine_ready: std::sync::atomic::AtomicBool,
    ui_ready: std::sync::atomic::AtomicBool,
}

impl ShellGate {
    fn reveal_if_ready(&self, app: &tauri::AppHandle) {
        use std::sync::atomic::Ordering;
        if self.engine_ready.load(Ordering::SeqCst) && self.ui_ready.load(Ordering::SeqCst) {
            show_main_window(app);
        }
    }
}

/// Called by the UI after its first paint (replaces a direct `window.show()`).
#[tauri::command]
fn shell_ready(app: tauri::AppHandle, webview: tauri::Webview, gate: State<'_, ShellGate>) {
    if webview.label() != "main" {
        return;
    }
    gate.ui_ready.store(true, std::sync::atomic::Ordering::SeqCst);
    gate.reveal_if_ready(&app);
}

/// Attaches to (or starts) the engine, retrying with backoff.
async fn start_engine_with_retries(sup: &Supervisor) -> Result<AttachedInfo, String> {
    let mut last_err = String::new();
    for attempt in 0..ENGINE_START_ATTEMPTS {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(1 << (attempt - 1))).await;
        }
        match sup.attach_or_start().await {
            Ok(info) => return Ok(info),
            Err(err) => {
                eprintln!("usagii: engine start attempt {} failed: {err}", attempt + 1);
                last_err = err.to_string();
            }
        }
    }
    Err(last_err)
}

/// "No engine = no shell": tells the user why, then exits. Never returns.
fn engine_fatal(app: &tauri::AppHandle, detail: &str) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    eprintln!("usagii: engine unavailable, quitting: {detail}");
    let message = format!(
        "Usagii can't run without its engine, and the engine couldn't be started.\n\n{detail}\n\nUsagii will now close."
    );
    let _ = app
        .dialog()
        .message(message)
        .title("Usagii engine unavailable")
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.exit(1);
}

/// Boots the engine before the shell is shown, then watches it for the app's whole lifetime.
fn spawn_engine_lifecycle(app: tauri::AppHandle, sup: Supervisor) {
    tauri::async_runtime::spawn(async move {
        match start_engine_with_retries(&sup).await {
            Ok(_) => {
                if let Some(gate) = app.try_state::<ShellGate>() {
                    gate.engine_ready.store(true, std::sync::atomic::Ordering::SeqCst);
                    gate.reveal_if_ready(&app);
                }
                // Backstop: reveal even if the UI never signals readiness (e.g. a JS boot error).
                let fallback = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    if let Some(window) = fallback.get_window("main") {
                        if window.is_visible().ok() == Some(false) {
                            show_main_window(&fallback);
                        }
                    }
                });
            }
            Err(err) => {
                let app = app.clone();
                let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &err)).await;
                return;
            }
        }

        // Watchdog: restart a crashed engine with a crash-loop budget; if it keeps dying or can't
        // come back, the shell exits too ("no engine = no shell").
        let mut recent_restarts: std::collections::VecDeque<std::time::Instant> =
            std::collections::VecDeque::new();
        loop {
            let Some(pid) = sup.engine_pid() else { return };
            match tokio::task::spawn_blocking(move || engine_link::wait_for_exit(pid)).await {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    eprintln!("usagii: wait_for_exit({pid}) failed ({err}); retrying monitor");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
                Err(err) => {
                    eprintln!("usagii: wait_for_exit({pid}) task error: {err}");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    continue;
                }
            }
            if sup.engine_pid() != Some(pid) {
                continue; // replaced by a newer engine (stale restart): watch that one
            }
            if sup.exit_was_expected() {
                return; // the shell is quitting the engine itself
            }

            let now = std::time::Instant::now();
            while recent_restarts
                .front()
                .is_some_and(|t| now.duration_since(*t) > WATCHDOG_RESTART_WINDOW)
            {
                recent_restarts.pop_front();
            }
            if recent_restarts.len() >= WATCHDOG_MAX_RESTARTS {
                let app = app.clone();
                let detail = format!(
                    "The engine crashed {WATCHDOG_MAX_RESTARTS} times within {} seconds.",
                    WATCHDOG_RESTART_WINDOW.as_secs()
                );
                let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &detail)).await;
                return;
            }
            recent_restarts.push_back(now);

            eprintln!("usagii: engine {pid} exited unexpectedly; restarting");
            if let Some(status) = app.try_state::<EngineStatusState>() {
                status.set_reconnecting(true);
            }
            let _ = tauri::Emitter::emit_to(&app, "main", ENGINE_STATUS_EVENT, "reconnecting");
            match start_engine_with_retries(&sup).await {
                Ok(info) => {
                    if let Some(vault) = app.try_state::<provider_keys::SystemKeyVault>() {
                        push_stored_keys(&info.pipe_name, &vault).await;
                    }
                    if let Some(status) = app.try_state::<EngineStatusState>() {
                        status.set_reconnecting(false);
                    }
                    let _ = tauri::Emitter::emit_to(&app, "main", ENGINE_STATUS_EVENT, "online");
                }
                Err(err) => {
                    let app = app.clone();
                    let _ = tokio::task::spawn_blocking(move || engine_fatal(&app, &err)).await;
                    return;
                }
            }
        }
    });
}

#[tauri::command]
async fn engine_attach(
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
) -> Result<AttachedInfo, String> {
    let info = supervisor
        .attach_or_start()
        .await
        .map_err(|e| e.to_string())?;
    push_stored_keys(&info.pipe_name, &vault).await;
    supervisor.start_genui_listener();
    Ok(info)
}

#[tauri::command]
async fn engine_detach(
    supervisor: State<'_, Supervisor>,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<(), String> {
    relay.disconnect().await;
    supervisor.detach().await;
    Ok(())
}

/// Opens the persistent AHP relay; frames arrive as `ahp://frames` events on `main` only.
#[tauri::command]
fn uia_snapshot(window_id: Option<String>) -> Result<platform::UiaSnapshot, String> {
    platform::default_platform().snapshot(window_id.as_deref())
}

#[tauri::command]
fn uia_invoke_element(request: platform::UiaActionRequest) -> Result<platform::UiaActionResult, String> {
    platform::default_platform().invoke(&request)
}

#[tauri::command]
async fn ahp_connect(
    webview: tauri::Webview,
    app: tauri::AppHandle,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay
        .connect(std::sync::Arc::new(ahp_relay::TauriAhpSink::new(app)))
        .await
        .map_err(|e| e.code().to_string())
}

/// Writes one AHP frame (handshake or action) to the engine.
#[tauri::command]
async fn ahp_send(
    webview: tauri::Webview,
    relay: State<'_, ahp_relay::AhpRelay>,
    line: String,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay.send(&line).await.map_err(|e| e.code().to_string())
}

#[tauri::command]
async fn ahp_disconnect(
    webview: tauri::Webview,
    relay: State<'_, ahp_relay::AhpRelay>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("forbidden".to_string());
    }
    relay.disconnect().await;
    Ok(())
}

#[tauri::command]
async fn engine_send(
    supervisor: State<'_, Supervisor>,
    raw_json: String,
) -> Result<String, String> {
    supervisor
        .request_frame(&raw_json)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn engine_stream(
    supervisor: State<'_, Supervisor>,
    raw_json: String,
) -> Result<Vec<String>, String> {
    supervisor
        .run_stream_frames(&raw_json)
        .await
        .map_err(|e| e.to_string())
}

/// Quitting the engine quits the shell too ("no engine = no shell").
#[tauri::command]
async fn engine_quit(
    app: tauri::AppHandle,
    supervisor: State<'_, Supervisor>,
    drain_timeout_ms: Option<u64>,
) -> Result<(), String> {
    let result = supervisor
        .quit_engine(drain_timeout_ms.unwrap_or(2_000))
        .await
        .map_err(|e| e.to_string());
    app.exit(0);
    result
}

/// Opens the native masked key input. Accepts only a locale; no key, path,
/// profile or WebView argument. Only the trusted main window may call it.
#[tauri::command]
async fn open_openrouter_key_input(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    locale: String,
) -> Result<bool, String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    // OpenRouter is now a persisted built-in provider: same path as any other provider key.
    provider_key_set_inner(supervisor.pipe_name(), &vault, "openrouter", &locale, None).await
}

fn require_main_window(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("unauthorized_window".to_string())
    }
}

/// Pushes every stored provider key to the engine over the private channel (D5). Called after
/// the engine is attached or started; failures for one provider never stop the others.
async fn push_stored_keys(pipe_name: &str, vault: &provider_keys::SystemKeyVault) {
    let Ok(ids) = vault.ids() else {
        return;
    };
    for id in ids {
        let Ok(Some(mut secret)) = vault.get(&id) else {
            continue;
        };
        let _ = native_key_prompt::submit_provider_frame_to_pipe(
            pipe_name,
            native_key_prompt::ProviderKeyOp::Set,
            &id,
            &mut secret,
        )
        .await;
    }
}

/// Native masked prompt for one provider's API key (never a WebView field). The entered key is
/// saved in Windows Credential Manager under the provider id and installed in the engine.
/// `label` is only shown as the dialog title. Returns `true` when a key was saved, `false` on cancel.
#[tauri::command]
async fn provider_key_set(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
    locale: String,
    label: Option<String>,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    let title = label
        .map(|l| {
            l.chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect::<String>()
        })
        .filter(|l| !l.trim().is_empty());
    provider_key_set_inner(supervisor.pipe_name(), &vault, &provider_id, &locale, title).await
}

/// Opens native GenUI credential entry and returns only a one-shot engine reference.
#[tauri::command]
async fn genui_secret_prompt(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
) -> Result<Option<String>, String> {
    require_main_window(&webview)?;
    let reference = preview_tabs::random_nonce("genui:").map_err(str::to_string)?;
    let Some(mut secret) = native_key_prompt::prompt_provider_key(
        "en",
        Some("Usagii — Provide secret for this chat interaction".to_string()),
    )
    .await?
    else {
        return Ok(None);
    };
    match native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::StageGenUi,
        &reference,
        &mut secret,
    )
    .await
    {
        Ok(true) => Ok(Some(reference)),
        _ => Err(native_key_prompt::safe_failure("en").to_string()),
    }
}

/// Shared by [`provider_key_set`] and the legacy OpenRouter command.
async fn provider_key_set_inner(
    pipe_name: &str,
    vault: &provider_keys::SystemKeyVault,
    provider_id: &str,
    locale: &str,
    title: Option<String>,
) -> Result<bool, String> {
    if !native_key_prompt::is_valid_provider_id(provider_id) {
        return Err("invalid_provider".to_string());
    }
    let Some(mut secret) = native_key_prompt::prompt_provider_key(locale, title).await? else {
        return Ok(false);
    };
    if vault.set(provider_id, &secret).is_err() {
        native_key_prompt::zeroize(&mut secret);
        return Err(native_key_prompt::safe_failure(locale).to_string());
    }
    let accepted = native_key_prompt::submit_provider_frame_to_pipe(
        pipe_name,
        native_key_prompt::ProviderKeyOp::Set,
        provider_id,
        &mut secret,
    )
    .await
    .map_err(|_| native_key_prompt::safe_failure(locale).to_string())?;
    if accepted {
        Ok(true)
    } else {
        Err(native_key_prompt::safe_failure(locale).to_string())
    }
}
/// Saves a key from Settings without returning it to the webview.
#[tauri::command]
async fn provider_key_store(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
    key: String,
) -> Result<bool, String> {
    let stored = require_main_window(&webview).and_then(|()| {
        vault
            .store_input(&provider_id, &key)
            .map_err(|error| error.code().to_string())
    });
    native_key_prompt::zeroize(&mut key.into_bytes());
    let mut secret = stored?;
    match native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::Set,
        &provider_id,
        &mut secret,
    )
    .await
    {
        Ok(true) => Ok(true),
        _ => Err("key_install_failed".to_string()),
    }
}

/// Deletes the provider's credential and drops the key from the engine. Returns whether a
/// stored credential existed.
#[tauri::command]
async fn provider_key_remove(
    webview: tauri::Webview,
    supervisor: State<'_, Supervisor>,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    let existed = vault
        .remove(&provider_id)
        .map_err(|e| e.code().to_string())?;
    // Best effort: an unreachable engine already holds no key.
    let _ = native_key_prompt::submit_provider_frame_to_pipe(
        supervisor.pipe_name(),
        native_key_prompt::ProviderKeyOp::Remove,
        &provider_id,
        &mut [],
    )
    .await;
    Ok(existed)
}

/// Whether a key is stored for the provider. Never returns the key.
#[tauri::command]
async fn provider_key_has(
    webview: tauri::Webview,
    vault: State<'_, provider_keys::SystemKeyVault>,
    provider_id: String,
) -> Result<bool, String> {
    require_main_window(&webview)?;
    vault.has(&provider_id).map_err(|e| e.code().to_string())
}

/// Preview IPC DTOs and pure command helpers, public so the contract tests
/// can serialise the exact shapes the Tauri commands return.
pub mod preview_ipc {
    use crate::{preview, preview_com, preview_tabs};

    /// Target of a blank tab (`tab_open` without a url). It is the search
    /// engine home because `about:blank` is outside the preview URL allowlist.
    pub const BLANK_TAB_URL: &str = "https://duckduckgo.com/";

    /// Broker status returned by `preview_open`, `preview_navigate` and
    /// `preview_broker_status`.
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct PreviewBrokerStatusDto {
        target_id: &'static str,
        kind: &'static str,
        url: String,
        isolation_verdict: &'static str,
        certification_kind: &'static str,
        #[serde(rename = "isWebView2Certification")]
        is_web_view2_certification: bool,
        is_real_device_certification: bool,
        attached_by: Option<String>,
        navigation_generation: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        blocked_reason_code: Option<&'static str>,
        pipe_name: String,
        attach_nonce: String,
    }

    /// Builds the broker status for an isolation verdict.
    pub fn build_preview_status_dto(
        verdict: &preview::IsolationVerdict,
        url: String,
        navigation_generation: u64,
        pipe_name: String,
        attach_nonce: String,
    ) -> PreviewBrokerStatusDto {
        let blocked = !matches!(verdict, preview::IsolationVerdict::Proven);
        PreviewBrokerStatusDto {
            target_id: preview::PREVIEW_WINDOW_LABEL,
            kind: "isolated_webview2",
            url,
            isolation_verdict: if blocked { "blocked" } else { "proven" },
            certification_kind: "isolated_webview2_brokered",
            is_web_view2_certification: false,
            is_real_device_certification: false,
            attached_by: None,
            navigation_generation,
            blocked_reason_code: if blocked {
                Some("isolation_blocked")
            } else {
                None
            },
            pipe_name,
            attach_nonce,
        }
    }

    /// Optional `tab_find` arguments.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct TabFindOpts {
        pub match_case: Option<bool>,
        pub backwards: Option<bool>,
    }

    /// Resolves the `tab_open` target; an absent url opens a blank tab.
    pub fn tab_open_url(url: Option<String>) -> String {
        url.unwrap_or_else(|| BLANK_TAB_URL.to_string())
    }

    /// Direction of a `tab_back` / `tab_forward` history move.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum HistoryDirection {
        Back,
        Forward,
    }

    /// Moves `tab_id` through its history, reading the can-go state from the
    /// tab's own port; `operation_failed` when the move is impossible.
    pub fn tab_history_move(
        registry: &preview_tabs::TabRegistry,
        tab_id: &str,
        direction: HistoryDirection,
        port: &dyn preview_com::PreviewComPort,
    ) -> Result<(), String> {
        match direction {
            HistoryDirection::Back => {
                preview_com::tab_back(registry, tab_id, port.can_go_back(), |_| Some(port))
            }
            HistoryDirection::Forward => {
                preview_com::tab_forward(registry, tab_id, port.can_go_forward(), |_| Some(port))
            }
        }
    }

    /// Resolves an optional command target: a supplied id must be a registered
    /// `preview-<n>` label (`forbidden_target` / `unknown_target`), an absent
    /// id means the active tab.
    pub fn resolve_requested_tab(
        registry: &preview_tabs::TabRegistry,
        requested: Option<String>,
    ) -> Result<String, String> {
        match requested {
            Some(id) => {
                if !preview_tabs::is_preview_tab_label(&id) {
                    return Err("forbidden_target".to_string());
                }
                if registry.get(&id).is_none() {
                    return Err("unknown_target".to_string());
                }
                Ok(id)
            }
            None => registry
                .active()
                .map(str::to_string)
                .ok_or_else(|| "unknown_target".to_string()),
        }
    }

    /// Page action of `tab_reload` / `tab_stop`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum PageAction {
        Reload,
        Stop,
    }

    /// Runs `action` on `tab_id` through the navigation core, which accepts
    /// only the active tab.
    pub fn tab_page_action(
        registry: &preview_tabs::TabRegistry,
        tab_id: &str,
        action: PageAction,
        port: &dyn preview_com::PreviewComPort,
    ) -> Result<(), String> {
        match action {
            PageAction::Reload => preview_com::tab_reload(registry, tab_id, |_| Some(port)),
            PageAction::Stop => preview_com::tab_stop(registry, tab_id, |_| Some(port)),
        }
    }

    /// Resolves the `tab_hard_reload` target. Its CDP path bypasses the
    /// navigation core, so the active-tab rule is enforced here.
    pub fn hard_reload_target(
        registry: &preview_tabs::TabRegistry,
        requested: Option<String>,
    ) -> Result<String, String> {
        let target = resolve_requested_tab(registry, requested)?;
        if registry.active() != Some(target.as_str()) {
            return Err("unknown_target".to_string());
        }
        Ok(target)
    }
}

use preview_ipc::{build_preview_status_dto, PreviewBrokerStatusDto, TabFindOpts};

struct PreviewRuntimeState {
    attach_nonce: std::sync::Mutex<String>,
    active_target: std::sync::Mutex<Option<String>>,
    current_url: std::sync::Mutex<String>,
    navigation_generation: std::sync::atomic::AtomicU64,
    #[cfg(windows)]
    broker_pipe: std::sync::Mutex<Option<String>>,
    #[cfg(windows)]
    broker_server: tokio::sync::Mutex<Option<preview_broker::Win32PipeBrokerServer>>,
}

/// M11 per-tab registry state. Kept separate from the single-preview state so
/// existing `preview_*` commands keep their exact behavior.
struct TabRuntimeState {
    registry: std::sync::Mutex<preview_tabs::TabRegistry>,
    suspend_locks:
        std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
}

impl Default for TabRuntimeState {
    fn default() -> Self {
        Self {
            registry: std::sync::Mutex::new(preview_tabs::TabRegistry::new()),
            suspend_locks: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }
}

impl TabRuntimeState {
    fn fresh_nonce(&self) -> Result<String, String> {
        preview_tabs::random_nonce("tab-nonce-").map_err(|_| "operation_failed".to_string())
    }

    fn suspend_lock_for(&self, tab_id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
        let mut guard = self
            .suspend_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .entry(tab_id.to_string())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    fn remove_suspend_lock(&self, tab_id: &str) {
        if let Ok(mut guard) = self.suspend_locks.lock() {
            guard.remove(tab_id);
        }
    }
}

impl Default for PreviewRuntimeState {
    fn default() -> Self {
        Self::new()
    }
}

impl PreviewRuntimeState {
    fn new() -> Self {
        Self {
            // An entropy failure leaves the nonce empty, which `PreviewBroker::attach` refuses
            // (fail closed) until the next tab rebind installs a fresh one.
            attach_nonce: std::sync::Mutex::new(
                preview_tabs::random_nonce("nonce-").unwrap_or_default(),
            ),
            active_target: std::sync::Mutex::new(None),
            current_url: std::sync::Mutex::new("http://127.0.0.1:4173/".to_string()),
            navigation_generation: std::sync::atomic::AtomicU64::new(1),
            #[cfg(windows)]
            broker_pipe: std::sync::Mutex::new(None),
            #[cfg(windows)]
            broker_server: tokio::sync::Mutex::new(None),
        }
    }

    /// Rebinds the broker target and nonce to the active tab without changing
    /// existing single-preview commands when no tab is active yet.
    fn rebind_active_tab(&self, tab_id: &str, nonce: String) {
        if let Ok(mut guard) = self.active_target.lock() {
            *guard = Some(tab_id.to_string());
        }
        if let Ok(mut guard) = self.attach_nonce.lock() {
            *guard = nonce;
        }
    }

    fn current_url_snapshot(&self) -> String {
        self.current_url
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "http://127.0.0.1:4173/".to_string())
    }

    fn record_navigation(&self, url: &str) -> u64 {
        if let Ok(mut guard) = self.current_url.lock() {
            *guard = url.to_string();
        }
        self.navigation_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    }

    fn generation_snapshot(&self) -> u64 {
        self.navigation_generation
            .load(std::sync::atomic::Ordering::SeqCst)
    }
}

fn evaluate_runtime_isolation(
    main_dir: &std::path::Path,
    preview_dir: &std::path::Path,
) -> (preview::IsolationProof, preview::IsolationVerdict) {
    let args = preview::production_preview_browser_args();
    let proof = preview::IsolationProof {
        separate_user_data_dir: preview::validate_preview_data_directory(main_dir, preview_dir)
            .is_ok(),
        zero_capabilities: preview::assert_capability_excludes_preview(include_str!(
            "../capabilities/default.json"
        ))
        .is_ok(),
        no_debug_port: !args.contains("--remote-debugging-port"),
        no_app_global_debug_flag: true,
        brokered_pipe_only: cfg!(windows),
    };
    let verdict = preview::evaluate_isolation_verdict(&proof);
    (proof, verdict)
}

fn apply_preview_bounds(
    preview_wv: &tauri::Webview,
    bounds: &preview::PreviewBounds,
) -> Result<(), String> {
    preview_wv
        .set_bounds(tauri::Rect {
            position: tauri::LogicalPosition::new(bounds.x.max(0.0), bounds.y.max(0.0)).into(),
            size: tauri::LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)).into(),
        })
        .map_err(|err| format!("preview set_bounds failed: {err}"))
}

/// Opens or reuses the isolated `"preview"` WebView2 child webview inside `"main"` (main webview only).
#[tauri::command]
async fn preview_open(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    url: String,
    bounds: Option<preview::PreviewBounds>,
) -> Result<PreviewBrokerStatusDto, String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if !preview::is_allowed_preview_url(&url) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        let parsed = tauri::Url::parse(&url).map_err(|_| "forbidden_target".to_string())?;
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = preview::preview_data_directory(&base_dir);
        let (proof, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        if verdict != preview::IsolationVerdict::Proven {
            return Err("automation_blocked".to_string());
        }

        let existed = app.get_webview(preview::PREVIEW_WINDOW_LABEL).is_some();
        let preview_wv = preview::ensure_isolated_preview_window(
            &app,
            &url,
            &main_dir,
            &base_dir,
            bounds.clone(),
        )?;
        if existed {
            preview_wv
                .navigate(parsed)
                .map_err(|err| format!("preview navigate failed: {err}"))?;
        }
        if let Some(ref next_bounds) = bounds {
            let _ = apply_preview_bounds(&preview_wv, next_bounds);
        }
        let _ = preview_wv.show();
        let sid = user::current_user_sid().map_err(|_| "unauthorized_peer".to_string())?;
        let session_id = preview_broker::current_process_session_id()
            .map_err(|_| "unauthorized_peer".to_string())?;
        let pipe_name = format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id());

        let state = app
            .try_state::<PreviewRuntimeState>()
            .ok_or_else(|| "automation_blocked".to_string())?;
        let attach_nonce = state
            .attach_nonce
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        {
            let mut server_guard = state.broker_server.lock().await;
            if server_guard.is_none() {
                let broker = std::sync::Arc::new(preview_broker::PreviewCdpBroker::new(
                    preview_broker::SameUserPeerVerifier {
                        expected_sid: sid,
                        expected_session_id: session_id,
                        expected_pid: None,
                    },
                    preview::WebView2CdpBackend::new(preview_wv),
                    preview::PREVIEW_WINDOW_LABEL.to_string(),
                    attach_nonce.clone(),
                    proof,
                ));
                let bound = preview_broker::Win32PipeBrokerServer::bind(&pipe_name, broker)
                    .await
                    .map_err(|err| err.code.as_str().to_string())?;
                *server_guard = Some(bound);
            }
        }
        if let Ok(mut guard) = state.broker_pipe.lock() {
            *guard = Some(pipe_name.clone());
        }
        let generation = state.record_navigation(&url);
        Ok(build_preview_status_dto(
            &verdict,
            url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("automation_blocked".to_string())
    }
}

/// Navigates the isolated `"preview"` child webview to an allowed URL (main webview only),
/// lazily opening the isolated child webview first if it has not been created yet.
#[tauri::command]
async fn preview_navigate(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    url: String,
    bounds: Option<preview::PreviewBounds>,
) -> Result<PreviewBrokerStatusDto, String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if !preview::is_allowed_preview_url(&url) {
        return Err("forbidden_target".to_string());
    }
    let parsed = tauri::Url::parse(&url).map_err(|_| "forbidden_target".to_string())?;
    let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) else {
        return preview_open(app, webview, url, bounds).await;
    };
    preview_wv
        .navigate(parsed)
        .map_err(|err| format!("preview navigate failed: {err}"))?;
    if let Some(ref next_bounds) = bounds {
        let _ = apply_preview_bounds(&preview_wv, next_bounds);
    }
    let _ = preview_wv.show();

    #[cfg(windows)]
    {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = preview::preview_data_directory(&base_dir);
        let (_, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        let state = app
            .try_state::<PreviewRuntimeState>()
            .ok_or_else(|| "automation_blocked".to_string())?;
        let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
        let pipe_name = state
            .broker_pipe
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id()));
        let attach_nonce = state
            .attach_nonce
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let generation = state.record_navigation(&url);
        Ok(build_preview_status_dto(
            &verdict,
            url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("automation_blocked".to_string())
    }
}

/// Updates the embedded `"preview"` child webview bounds to match its viewport slot (main webview only).
#[tauri::command]
async fn preview_set_bounds(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    bounds: preview::PreviewBounds,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) {
        apply_preview_bounds(&preview_wv, &bounds)?;
        #[cfg(windows)]
        if bounds.bottom_left_radius.is_some() || bounds.bottom_right_radius.is_some() {
            let radii = (
                bounds.bottom_left_radius.unwrap_or(23.0),
                bounds.bottom_right_radius.unwrap_or(23.0),
            );
            preview_tabs::apply_preview_corner_clip(
                &app,
                &preview_wv,
                (bounds.x, bounds.y, bounds.width, bounds.height),
                radii,
            );
        }
    }
    Ok(())
}

/// Hides or shows the isolated `"preview"` child webview when shell sheets cover the viewport (R13).
#[tauri::command]
async fn preview_set_visibility(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    visible: bool,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if let Some(preview_wv) = app.get_webview(preview::PREVIEW_WINDOW_LABEL) {
        if visible {
            preview_wv.show().map_err(|err| format!("{err}"))?;
        } else {
            preview_wv.hide().map_err(|err| format!("{err}"))?;
        }
    }
    Ok(())
}

/// Transfers explicit keyboard focus between the trusted shell and the `"preview"` child webview (R13).
#[tauri::command]
async fn preview_focus(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target: Option<String>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    let resolved_target = target.unwrap_or_else(|| preview::PREVIEW_WINDOW_LABEL.to_string());
    let focus_label = match resolved_target.as_str() {
        "preview" => preview::PREVIEW_WINDOW_LABEL,
        "main" => "main",
        _ => return Err("forbidden_target".to_string()),
    };
    if let Some(target_wv) = app.get_webview(focus_label) {
        target_wv.set_focus().map_err(|err| format!("{err}"))?;
    }
    Ok(())
}

/// Reports the current isolation verdict and broker status without enabling global flags.
#[tauri::command]
async fn preview_broker_status(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> Result<PreviewBrokerStatusDto, String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    let state = app.try_state::<PreviewRuntimeState>();
    let attach_nonce = state
        .as_ref()
        .map(|s| s.attach_nonce.lock().map(|g| g.clone()).unwrap_or_default())
        .unwrap_or_default();
    let current_url = state
        .as_ref()
        .map(|s| s.current_url_snapshot())
        .unwrap_or_else(|| "http://127.0.0.1:4173/".to_string());
    let generation = state.as_ref().map(|s| s.generation_snapshot()).unwrap_or(1);
    #[cfg(windows)]
    {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let main_dir = base_dir.join("main-webview2");
        let preview_dir = preview::preview_data_directory(&base_dir);
        let (_, verdict) = evaluate_runtime_isolation(&main_dir, &preview_dir);
        let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
        let pipe_name = state
            .and_then(|s| s.broker_pipe.lock().ok().and_then(|g| g.clone()))
            .unwrap_or_else(|| format!(r"\\.\pipe\usagii-preview-{sid}-{}", std::process::id()));
        Ok(build_preview_status_dto(
            &verdict,
            current_url,
            generation,
            pipe_name,
            attach_nonce,
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(build_preview_status_dto(
            &preview::IsolationVerdict::Blocked(vec!["brokered_pipe_only"]),
            current_url,
            generation,
            String::new(),
            attach_nonce,
        ))
    }
}

// ---- M11 tab commands (S11.13) ------------------------------------------
// Thin wrappers: authenticate the caller, delegate to the testable core, and
// drive real child webviews on Windows. No navigation/tool handlers here.

const TAB_CAP: usize = 16;

fn require_main_caller(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() != "main" {
        Err("unauthorized_window".to_string())
    } else {
        Ok(())
    }
}

#[tauri::command]
async fn tab_list(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
) -> Result<preview_tabs::TabList, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    preview_tabs::tab_list(&registry, webview.label())
}

#[tauri::command]
async fn tab_open(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    url: Option<String>,
) -> Result<preview_tabs::PreviewTabSnapshot, String> {
    require_main_caller(&webview)?;
    let url = preview_ipc::tab_open_url(url);
    let mut registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    #[cfg(windows)]
    let build = |label: &str, url: &str| {
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        preview_tabs::TabWindowManager::new(app, base_dir).open_tab(label, url)
    };
    #[cfg(not(windows))]
    let build = |_: &str, _: &str| {
        let _ = app;
        Ok(())
    };
    preview_tabs::tab_open_snapshot_with_builder(&mut registry, &url, TAB_CAP, build)
}

#[tauri::command]
async fn tab_close(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    if !preview_tabs::is_preview_tab_label(&tab_id) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.stop_for_target(&app, &tab_id);
        }
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let manager = preview_tabs::TabWindowManager::new(app.clone(), base_dir);
        // Drop the per-tab suspend lock whatever the close outcome, so no entry leaks.
        let closed = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())
            .and_then(|mut registry| manager.close_tab(&mut registry, &tab_id));
        state.remove_suspend_lock(&tab_id);
        closed?;
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        let closed = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())
            .and_then(|mut registry| preview_tabs::tab_close(&mut registry, &tab_id));
        state.remove_suspend_lock(&tab_id);
        closed?;
    }
    Ok(())
}

#[tauri::command]
async fn tab_switch(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    // Draw the published nonce before switching, so an entropy failure changes nothing.
    let fresh = state.fresh_nonce()?;
    // Rebind the active tab and a fresh nonce through the core callback.
    {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_switch(&mut registry, &tab_id, &mut |active, nonce| {
            let _ = (active, nonce); // nonce is tracked by TabRuntimeState below
        })?;
    }
    // Publish the fresh nonce on the single-preview state so the existing
    // broker commands bind to the active tab without changing their behavior.
    if let Some(preview_state) = app.try_state::<PreviewRuntimeState>() {
        preview_state.rebind_active_tab(&tab_id, fresh);
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
            bridge.stop_all(&app);
        }
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        let active_clip = registry
            .get(&tab_id)
            .map(|record| (record.bounds, record.corner_radii));
        let others: Vec<String> = registry
            .order()
            .iter()
            .filter(|label| label.as_str() != tab_id)
            .cloned()
            .collect();
        drop(registry);
        if let Some(preview_wv) = app.get_webview(&tab_id) {
            let _ = preview_wv.show();
            preview_tabs::notify_webview_visible(&preview_wv);
            if let Some((bounds, radii)) = active_clip {
                preview_tabs::apply_preview_corner_clip(&app, &preview_wv, bounds, radii);
            }
        }
        for label in others {
            if let Some(other) = app.get_webview(&label) {
                let _ = other.hide();
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn tab_set_bounds(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    bounds: preview::PreviewBounds,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let radii = match (bounds.bottom_left_radius, bounds.bottom_right_radius) {
        (None, None) => None,
        (bl, br) => Some((bl.unwrap_or(23.0), br.unwrap_or(23.0))),
    };
    {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_bounds_with_radii(
            &mut registry,
            &tab_id,
            (bounds.x, bounds.y, bounds.width, bounds.height),
            radii,
        )?;
    }
    #[cfg(windows)]
    {
        let physical = match (
            bounds.physical_x,
            bounds.physical_y,
            bounds.physical_width,
            bounds.physical_height,
        ) {
            (Some(px), Some(py), Some(pw), Some(ph)) if pw > 0 && ph > 0 => Some((px, py, pw, ph)),
            _ => None,
        };
        let base_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|err| format!("app_local_data_dir failed: {err}"))?;
        let manager = preview_tabs::TabWindowManager::new(app.clone(), base_dir);
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        let _ = registry.set_physical_bounds(&tab_id, physical);
        manager.set_bounds(&mut registry, &tab_id)?;
    }
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[tauri::command]
async fn tab_set_visibility(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    visible: bool,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let clip_info = {
        let mut registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_tabs::tab_visibility(&mut registry, &tab_id, visible)?;
        registry
            .get(&tab_id)
            .map(|record| (record.bounds, record.corner_radii))
    };
    #[cfg(windows)]
    {
        use tauri::Manager;
        let is_swapped = app
            .try_state::<webview2_bridge::WebView2BridgeState>()
            .is_some_and(|bridge| bridge.is_target_swapped(&tab_id));
        if !visible && is_swapped {
            if let Some(bridge) = app.try_state::<webview2_bridge::WebView2BridgeState>() {
                bridge.stop_for_target(&app, &tab_id);
            }
        }
        if let Some(preview_wv) = app.get_webview(&tab_id) {
            if visible {
                if !is_swapped {
                    let _ = preview_wv.show();
                    preview_tabs::notify_webview_visible(&preview_wv);
                    if let Some((bounds, radii)) = clip_info {
                        preview_tabs::apply_preview_corner_clip(&app, &preview_wv, bounds, radii);
                    }
                }
            } else {
                let _ = preview_wv.hide();
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (&app, clip_info);
    Ok(())
}

#[tauri::command]
async fn tab_set_suspended(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    preview_state: tauri::State<'_, PreviewRuntimeState>,
    tab_id: String,
    suspended: bool,
) -> Result<(), String> {
    preview_tabs::validate_command_caller(webview.label(), &tab_id)?;
    {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        if registry.get(&tab_id).is_none() {
            return Err("unknown_target".to_string());
        }
    }
    let suspend_lock = state.suspend_lock_for(&tab_id);
    let _guard = suspend_lock.lock().await;
    // Checked under the per-tab suspend lock, right before suspending, so the check is as fresh
    // as it can be. The broker's attach path cannot take this lock, so it is re-checked below too.
    #[cfg(windows)]
    if suspended && broker_target_attached(&preview_state, &tab_id).await {
        return Ok(());
    }
    #[cfg(not(windows))]
    let _ = &preview_state;
    let Some(preview_wv) = app.get_webview(&tab_id) else {
        return Ok(());
    };
    preview_com::set_tab_suspended_async(preview_wv.clone(), suspended).await?;
    // An automation client that attached while TrySuspend was in flight must not be left talking
    // to a frozen renderer: undo the suspend. Limits: this runs only if TrySuspend completed in
    // time, and today the broker is bound to the standalone preview target, so a tab id never
    // matches `is_target_attached` until the two target identities are unified.
    #[cfg(windows)]
    if suspended && broker_target_attached(&preview_state, &tab_id).await {
        preview_com::set_tab_suspended_async(preview_wv, false).await?;
    }
    Ok(())
}

/// True when a CDP automation peer is attached to `tab_id` through the preview broker.
#[cfg(windows)]
async fn broker_target_attached(preview_state: &PreviewRuntimeState, tab_id: &str) -> bool {
    preview_state
        .broker_server
        .lock()
        .await
        .as_ref()
        .is_some_and(|server| server.is_target_attached(tab_id))
}

// ---- M11 navigation command wrappers (S11.14) ----------------------------

#[tauri::command]
async fn tab_navigate(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    #[cfg(windows)]
    let navigate = |label: &str, url: &str| {
        let target = webview.app_handle().get_webview(label)?;
        Some(
            tauri::Url::parse(url)
                .map_err(|err| err.to_string())
                .and_then(|url| target.navigate(url).map_err(|err| err.to_string())),
        )
    };
    #[cfg(not(windows))]
    let navigate = |_: &str, _: &str| Some(Err("operation_failed".to_string()));
    preview_tabs::tab_navigate(&registry, &tab_id, &url, navigate)
}

fn active_tab_id(state: &TabRuntimeState) -> Result<String, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    registry
        .active()
        .map(str::to_string)
        .ok_or_else(|| "unknown_target".to_string())
}

#[cfg(windows)]
fn tab_com_port(
    app: &tauri::AppHandle,
    tab_id: &str,
    state: &TabRuntimeState,
) -> Option<preview_com::WebView2PreviewCom> {
    use tauri::Manager;
    let registered = state
        .registry
        .lock()
        .ok()
        .and_then(|registry| registry.get(tab_id).cloned());
    registered?;
    let webview = app.get_webview(tab_id)?;
    Some(preview_com::WebView2PreviewCom::new(webview))
}

#[tauri::command]
async fn tab_back(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_history_command(
        &webview,
        &state,
        tab_id,
        preview_ipc::HistoryDirection::Back,
    )
}

fn tab_history_command(
    webview: &tauri::Webview,
    state: &TabRuntimeState,
    tab_id: Option<String>,
    direction: preview_ipc::HistoryDirection,
) -> Result<(), String> {
    require_main_caller(webview)?;
    let target = resolve_target_tab_id(state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, state)
            .ok_or_else(|| "unknown_target".to_string())?;
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_ipc::tab_history_move(&registry, &target, direction, &port)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, direction);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn tab_forward(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_history_command(
        &webview,
        &state,
        tab_id,
        preview_ipc::HistoryDirection::Forward,
    )
}

#[tauri::command]
async fn tab_reload(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_page_command(&webview, &state, tab_id, preview_ipc::PageAction::Reload)
}

fn tab_page_command(
    webview: &tauri::Webview,
    state: &TabRuntimeState,
    tab_id: Option<String>,
    action: preview_ipc::PageAction,
) -> Result<(), String> {
    require_main_caller(webview)?;
    let target = resolve_target_tab_id(state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, state)
            .ok_or_else(|| "unknown_target".to_string())?;
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_ipc::tab_page_action(&registry, &target, action, &port)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, action);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn tab_stop(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    tab_page_command(&webview, &state, tab_id, preview_ipc::PageAction::Stop)
}

#[tauri::command]
async fn tab_hard_reload(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = {
        let registry = state
            .registry
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        preview_ipc::hard_reload_target(&registry, tab_id)?
    };
    #[cfg(windows)]
    {
        use tauri::Manager;
        let webview = webview
            .app_handle()
            .get_webview(&active)
            .ok_or_else(|| "unknown_target".to_string())?;
        let backend = preview::WebView2CdpBackend::new(webview);
        let _reply =
            backend.call_devtools_protocol_method("Page.reload", r#"{"ignoreCache":true}"#)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = active;
        Err("operation_failed".to_string())
    }
}

// ---- M11 overflow-tool command wrappers (S11.15) -------------------------

fn resolve_target_tab_id(
    state: &TabRuntimeState,
    requested: Option<String>,
) -> Result<String, String> {
    let registry = state
        .registry
        .lock()
        .map_err(|_| "operation_failed".to_string())?;
    preview_ipc::resolve_requested_tab(&registry, requested)
}

#[tauri::command]
async fn tab_open_devtools(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    user_initiated: Option<bool>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    if !preview_tabs::is_preview_tab_label(&tab_id) {
        return Err("forbidden_target".to_string());
    }
    let id = active_tab_id(&state)?;
    if id != tab_id {
        return Err("unknown_target".to_string());
    }
    preview_com::open_devtools(&tab_id, user_initiated.unwrap_or(true), |label| {
        #[cfg(windows)]
        {
            use tauri::Manager;
            let target = webview
                .app_handle()
                .get_webview(label)
                .ok_or_else(|| "unknown_target".to_string())?;
            // Separate in-process DevTools window only; never main, no debug port.
            target.open_devtools();
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = label;
            Err("operation_failed".to_string())
        }
    })
}

#[tauri::command]
async fn tab_set_zoom(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
    factor: f64,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::set_zoom(&port, &target, factor)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, factor);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn tab_clear_data(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = active_tab_id(&state)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &active, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::clear_data(&port, &active)
    }
    #[cfg(not(windows))]
    {
        let _ = active;
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn tab_find(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
    text: String,
    opts: Option<TabFindOpts>,
) -> Result<String, String> {
    require_main_caller(&webview)?;
    let _ = opts;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &target, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::find_in_page(&port, &target, &text)
    }
    #[cfg(not(windows))]
    {
        let _ = (target, text);
        Err("find_unsupported".to_string())
    }
}

#[tauri::command]
async fn tab_runtime_capabilities(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
) -> Result<preview_com::PreviewFeatureSupport, String> {
    require_main_caller(&webview)?;
    if !preview_tabs::is_preview_tab_label(&tab_id) {
        return Err("forbidden_target".to_string());
    }
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &tab_id, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::probe_runtime_features(&port, &tab_id)
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Ok(preview_com::detect_preview_features(
            preview_com::RuntimeFeatureFlags {
                has_webview2_13: false,
                has_webview2_15: false,
                has_webview2_28: false,
            },
        ))
    }
}

#[tauri::command]
async fn tab_set_color_scheme(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    scheme: String,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let active = active_tab_id(&state)?;
    #[cfg(windows)]
    {
        let port = tab_com_port(webview.app_handle(), &active, &state)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::set_color_scheme(&port, &active, &scheme)
    }
    #[cfg(not(windows))]
    {
        let _ = (active, scheme);
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn tab_set_device_metrics(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: String,
    metrics: Option<preview_com::PreviewDeviceMetrics>,
) -> Result<(), String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, Some(tab_id))?;
    #[cfg(windows)]
    {
        let app = webview.app_handle();
        let child = app
            .get_webview(&target)
            .ok_or_else(|| "unknown_target".to_string())?;
        preview_com::apply_device_metrics(child.clone(), metrics.as_ref())?;
        preview_tabs::force_webview_viewport_sync(&child);
        let clip_info = state.registry.lock().ok().and_then(|registry| {
            registry
                .get(&target)
                .map(|record| (record.bounds, record.corner_radii))
        });
        if let Some((bounds, radii)) = clip_info {
            preview_tabs::apply_preview_corner_clip(app, &child, bounds, radii);
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (target, metrics);
        Err("unsupported".to_string())
    }
}

#[tauri::command]
async fn tab_capture_preview(
    webview: tauri::Webview,
    state: tauri::State<'_, TabRuntimeState>,
    tab_id: Option<String>,
) -> Result<String, String> {
    require_main_caller(&webview)?;
    let target = resolve_target_tab_id(&state, tab_id)?;
    #[cfg(windows)]
    {
        let child = webview
            .app_handle()
            .get_webview(&target)
            .ok_or_else(|| "unknown_target".to_string())?;
        let raw = preview::WebView2CdpBackend::new(child).call_devtools_protocol_method(
            "Page.captureScreenshot",
            r#"{"format":"jpeg","quality":85}"#,
        )?;
        let parsed: serde_json::Value =
            serde_json::from_str(&raw).map_err(|err| format!("operation_failed: {err}"))?;
        let data = parsed
            .get("data")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "operation_failed".to_string())?;
        Ok(format!("data:image/jpeg;base64,{data}"))
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("operation_failed".to_string())
    }
}

#[tauri::command]
async fn open_external(webview: tauri::Webview, url: String) -> Result<(), String> {
    require_main_caller(&webview)?;
    preview_com::open_external(&url, |target| {
        use tauri_plugin_shell::ShellExt;
        #[cfg(windows)]
        {
            webview
                .shell()
                .command("explorer")
                .args([target])
                .spawn()
                .map(|_| ())
                .map_err(|_| "operation_failed".to_string())
        }
        #[cfg(not(windows))]
        {
            let _ = (webview, target);
            Err("operation_failed".to_string())
        }
    })
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Tray icon: left click shows the window; the menu offers Show and Quit. Quit stops the
/// engine (drain briefly, then force-kill) before the app exits, so nothing is left running.
fn build_tray(app: &tauri::App, supervisor: Supervisor) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = MenuItem::with_id(app, "tray-show", "Show Usagii", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit Usagii", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main-tray")
        .tooltip("Usagii")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "tray-show" => show_main_window(app),
            "tray-quit" => {
                let sup = supervisor.clone();
                tauri::async_runtime::block_on(async move {
                    let _ = sup.quit_engine(2_000).await;
                });
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Builds and runs the Tauri application; exits with code 1 if it cannot start.
pub fn run() {
    let sid = user::current_user_sid().unwrap_or_else(|_| "local".to_string());
    // In debug builds, `USAGII_DEV_INSTANCE` scopes the engine pipe/mutex so a worktree
    // `tauri dev` can run side-by-side with another Usagii instance without attaching to
    // or terminating its engine. Ignored in release builds.
    let dev_instance = if cfg!(debug_assertions) {
        let raw = std::env::var("USAGII_DEV_INSTANCE").ok();
        user::sanitize_dev_instance(raw.as_deref())
    } else {
        None
    };
    let pipe_name = user::pipe_name_for_sid_with_instance(&sid, dev_instance.as_deref());
    let lock_name = user::lock_name_for_sid_with_instance(&sid, dev_instance.as_deref());

    // Before the Builder: config windows create their WebView2 profile during app setup.
    // Skip legacy user-data migrations for isolated dev instances.
    if dev_instance.is_none() {
        legacy_migration::run_startup_migrations(&user::legacy_lock_name_for_sid(&sid));
    }
    let (spawn_cfg, force_fresh_on_start) = resolve_engine_spawn();
    let mut supervisor = Supervisor::new(pipe_name.clone(), lock_name, spawn_cfg)
        .with_force_fresh_on_start(force_fresh_on_start);
    if dev_instance.is_none() {
        supervisor = supervisor.with_legacy_lock_name(user::legacy_lock_name_for_sid(&sid));
    }
    let close_supervisor = supervisor.clone();
    let abort_supervisor = supervisor.clone();
    let tray_supervisor = supervisor.clone();
    let setup_supervisor = supervisor.clone();
    let setup_dev_instance = dev_instance.clone();
    let relay = ahp_relay::AhpRelay::new(&pipe_name);
    let abort_relay = relay.clone();
    let close_relay = relay.clone();

    // Tauri requires the single-instance plugin to be registered first.
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |_app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let sup = abort_supervisor.clone();
                        let relay = abort_relay.clone();
                        tauri::async_runtime::spawn(async move {
                            // Fast path: AHP aborts never queue behind the v1 supervisor mutex.
                            if relay.is_connected().await {
                                relay.abort_running().await;
                            }
                            // Backstop: v1 abort.all covers turns AHP has not observed.
                            let _ = sup.request_frame(hotkey::ABORT_ALL_FRAME).await;
                        });
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(move |app| {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            if let Some(ref inst) = setup_dev_instance {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_title(&format!("Usagii [dev:{inst}]"));
                }
            }
            build_tray(app, tray_supervisor.clone())?;
            let genui_app = app.handle().clone();
            setup_supervisor.set_push_sink(std::sync::Arc::new(move |line: String| {
                let _ = tauri::Emitter::emit_to(
                    &genui_app,
                    "main",
                    supervisor::GENUI_FRAME_EVENT,
                    line,
                );
            }));
            let reconnect_app = app.handle().clone();
            setup_supervisor.set_reconnect_sink(std::sync::Arc::new(move || {
                let _ = tauri::Emitter::emit_to(
                    &reconnect_app,
                    "main",
                    supervisor::ENGINE_RECONNECTED_EVENT,
                    (),
                );
            }));
            app.manage(preview_events::TabEventState::new(std::sync::Arc::new(
                preview_events::TauriEventSink::new(app.handle().clone()),
            )));
            #[cfg(windows)]
            {
                let opener_app = app.handle().clone();
                app.manage(preview_com::NewTabOpener::new(move |opener, url| {
                    let state = opener_app
                        .try_state::<TabRuntimeState>()
                        .ok_or_else(|| "operation_failed".to_string())?;
                    // try_lock: this runs on the UI thread, and tab_open holds the
                    // registry lock while add_child waits on that same thread.
                    let mut registry = state
                        .registry
                        .try_lock()
                        .map_err(|_| "operation_failed".to_string())?;
                    let base_dir = opener_app
                        .path()
                        .app_local_data_dir()
                        .map_err(|_| "operation_failed".to_string())?;
                    let manager = preview_tabs::TabWindowManager::new(opener_app.clone(), base_dir);
                    preview_tabs::tab_open_from_page(
                        &mut registry,
                        opener,
                        url,
                        TAB_CAP,
                        |label, url| manager.open_tab(label, url),
                        opener_app
                            .try_state::<preview_events::TabEventState>()
                            .as_deref(),
                    )
                }));
            }
            if let Err(err) = app
                .global_shortcut()
                .register(hotkey::DEFAULT_ABORT_SHORTCUT)
            {
                eprintln!(
                    "usagii: abort hotkey registration conflict ({}): {err}",
                    hotkey::DEFAULT_ABORT_SHORTCUT
                );
            }
            // The window stays hidden until the engine is attached (see ShellGate).
            spawn_engine_lifecycle(app.handle().clone(), setup_supervisor.clone());
            #[cfg(windows)]
            {
                let prewarm_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(base_dir) = prewarm_handle.path().app_local_data_dir() {
                        let _ = preview::prewarm_preview_environment_dir(&base_dir);
                        preview::spawn_async_ephemeral_orphan_sweep(base_dir);
                    }
                });
            }
            Ok(())
        })
        .manage(supervisor)
        .manage(ShellGate::default())
        .manage(EngineStatusState::default())
        .manage(relay)
        .manage(provider_keys::SystemKeyVault::default())
        .manage(PreviewRuntimeState::new())
        .manage(TabRuntimeState::default())
        .manage(webview2_bridge::WebView2BridgeState::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                if let Some(bridge) = webview.try_state::<webview2_bridge::WebView2BridgeState>() {
                    bridge.stop_all(webview.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            shell_ready,
            engine_link_status,
            engine_attach,
            engine_detach,
            engine_send,
            engine_stream,
            engine_quit,
            ahp_connect,
            ahp_send,
            ahp_disconnect,
            open_openrouter_key_input,
            provider_key_set,
            genui_secret_prompt,
            provider_key_store,
            provider_key_remove,
            provider_key_has,
            preview_open,
            preview_navigate,
            preview_set_bounds,
            preview_set_visibility,
            preview_focus,
            preview_broker_status,
            tab_list,
            tab_open,
            tab_close,
            tab_switch,
            tab_set_bounds,
            tab_set_visibility,
            tab_set_suspended,
            tab_navigate,
            tab_back,
            tab_forward,
            tab_reload,
            tab_stop,
            tab_hard_reload,
            tab_open_devtools,
            tab_set_zoom,
            tab_clear_data,
            tab_find,
            tab_runtime_capabilities,
            tab_set_color_scheme,
            tab_set_device_metrics,
            tab_capture_preview,
            open_external,
            webview2_bridge::webview2_bridge_capture_frame,
            webview2_bridge::webview2_bridge_set_visible,
            webview2_bridge::webview2_bridge_set_cutouts,
            webview2_bridge::webview2_bridge_start_screencast,
            webview2_bridge::webview2_bridge_stop_screencast,
            webview2_bridge::webview2_bridge_set_background_color,
            webview2_bridge::webview2_bridge_dispatch_wheel,
            webview2_bridge::webview2_bridge_dispatch_click,
            uia_snapshot,
            uia_invoke_element
        ])
        .on_window_event(move |window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(_) => {
                    webview2_bridge::notify_parent_window_moved(window.app_handle());
                }
                WindowEvent::Destroyed => {
                    if let Some(bridge) = window
                        .app_handle()
                        .try_state::<webview2_bridge::WebView2BridgeState>()
                    {
                        bridge.stop_all(window.app_handle());
                    }
                    // Closing the app stops the engine too (drain open turns briefly, then
                    // force-kill). Blocking here keeps the process alive until the engine is gone.
                    let sup = close_supervisor.clone();
                    let relay = close_relay.clone();
                    tauri::async_runtime::block_on(async move {
                        relay.disconnect().await;
                        let _ = sup.quit_engine(2_000).await;
                    });
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!());

    if let Err(err) = result {
        eprintln!("usagii: failed to start: {err}");
        std::process::exit(1);
    }
}
