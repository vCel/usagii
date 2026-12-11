//! Isolated native preview WebView2 environment, isolation proof and capability guards (R1–R3, R13).
//!
//! No TCP `--remote-debugging-port` is ever passed in production; automation goes exclusively
//! through the authenticated Win32 named-pipe broker (`preview_broker.rs`) calling
//! `ICoreWebView2::CallDevToolsProtocolMethod`.

use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Window label reserved for the untrusted preview WebView2 environment.
pub const PREVIEW_WINDOW_LABEL: &str = "preview";

/// Default wry browser flags that must be preserved when customizing WebView2 arguments.
pub const WRY_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// wry defaults plus `CalculateNativeWinOcclusion` off, in a single `--disable-features` flag (Chromium keeps
/// only the last one). With occlusion tracking on, an occluded window drops its compositor surface and
/// shows black for a frame when it is focused again. Must match `additionalBrowserArgs` in `tauri.conf.json`.
pub const OCCLUSION_SAFE_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// Distinct user-data directory for the preview WebView2 environment (never shared with `main`).
pub fn preview_data_directory(base_dir: &Path) -> PathBuf {
    base_dir.join("preview-webview2")
}

/// Pre-creates the isolated preview WebView2 user-data directory on disk in the background after
/// main window paint so first-time `BrowserPreviewPanel` creation avoids synchronous directory setup.
pub fn prewarm_preview_environment_dir(base_dir: &Path) -> Result<PathBuf, String> {
    let dir = preview_data_directory(base_dir);
    fs::create_dir_all(&dir)
        .map_err(|err| format!("failed to prewarm preview data directory: {err}"))?;
    Ok(dir)
}

const MAX_PROFILE_ID_LEN: usize = 64;

/// Sentinel file placed inside ephemeral preview profile folders so startup orphan sweeps only
/// remove directories created as ephemeral.
pub const EPHEMERAL_PROFILE_SENTINEL: &str = ".usagii-ephemeral";

const WINDOWS_RESERVED_PROFILE_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Validates a preview profile identifier so it can never perform path traversal or collide with
/// Windows reserved device names.
pub fn sanitize_profile_id(profile_id: &str) -> Result<String, String> {
    if profile_id.is_empty() || profile_id.len() > MAX_PROFILE_ID_LEN {
        return Err("invalid_profile_id".to_string());
    }
    if !profile_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("invalid_profile_id".to_string());
    }
    let upper = profile_id.to_ascii_uppercase();
    if WINDOWS_RESERVED_PROFILE_NAMES.contains(&upper.as_str()) {
        return Err("invalid_profile_id".to_string());
    }
    Ok(profile_id.to_string())
}

/// Resolves a preview profile directory guaranteed to live strictly inside
/// `preview_data_directory(base_dir)/profiles/`.
pub fn resolve_preview_profile_dir(
    base_dir: &Path,
    profile_id: &str,
    instance_id: u64,
    ephemeral: bool,
) -> Result<PathBuf, String> {
    let safe = sanitize_profile_id(profile_id)?;
    let profiles_root = preview_data_directory(base_dir).join("profiles");
    let leaf = if ephemeral {
        format!("{safe}-ephemeral-{}-{instance_id}", std::process::id())
    } else {
        safe
    };
    let candidate = profiles_root.join(leaf);
    if candidate
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("path_traversal".to_string());
    }
    Ok(candidate)
}

/// Verifies `target` is a strict descendant of `preview_data_directory(base_dir)/profiles/`
/// before any recursive delete.
pub fn verify_safe_ephemeral_delete(base_dir: &Path, target: &Path) -> Result<(), String> {
    let profiles_root = preview_data_directory(base_dir).join("profiles");
    if target == profiles_root || !target.starts_with(&profiles_root) {
        return Err("path_traversal".to_string());
    }
    if target
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("path_traversal".to_string());
    }
    if profiles_root.exists() && target.exists() {
        let canon_root = fs::canonicalize(&profiles_root).map_err(|_| "path_traversal".to_string())?;
        let canon_target = fs::canonicalize(target).map_err(|_| "path_traversal".to_string())?;
        if canon_target == canon_root || !canon_target.starts_with(&canon_root) {
            return Err("path_traversal".to_string());
        }
    }
    Ok(())
}

/// Extracts `<pid>` from an ephemeral profile folder name `<id>-ephemeral-<pid>-<instance_id>`
/// (see [`resolve_preview_profile_dir`]). `<id>` may itself contain `-`, so this parses from the
/// right.
fn ephemeral_profile_owner_pid(dir_name: &str) -> Option<u32> {
    let (rest, instance) = dir_name.rsplit_once('-')?;
    let (prefix, pid) = rest.rsplit_once('-')?;
    if !prefix.ends_with("-ephemeral") || instance.parse::<u64>().is_err() {
        return None;
    }
    pid.parse().ok()
}

/// True when `pid` names a running process. Errs on the side of "alive": a process we may not
/// open (another user's) still counts, and so does a reused pid, so a live profile is never
/// swept; the worst case is an orphan surviving until a later sweep.
fn process_is_alive(pid: u32) -> bool {
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{
            CloseHandle, GetLastError, ERROR_ACCESS_DENIED, WAIT_TIMEOUT,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };
        // SAFETY: a non-null OpenProcess result is an owned handle, closed below.
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                return GetLastError() == ERROR_ACCESS_DENIED;
            }
            let alive = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
            CloseHandle(handle);
            alive
        }
    }
    #[cfg(not(windows))]
    {
        // Preview tabs are Windows-only; elsewhere only this process is known to be alive.
        false
    }
}

/// Sweeps any orphaned ephemeral profile folders (marked with `EPHEMERAL_PROFILE_SENTINEL`)
/// left behind after a crash. Persistent profiles without the sentinel are untouched, and so are
/// ephemeral folders whose owning process (the `<pid>` in the folder name) is still running, so a
/// second concurrent instance never deletes the first one's live profiles.
pub fn sweep_orphaned_ephemeral_profiles(base_dir: &Path) -> usize {
    let profiles_root = preview_data_directory(base_dir).join("profiles");
    let Ok(entries) = fs::read_dir(&profiles_root) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let owner_alive = entry
            .file_name()
            .to_str()
            .and_then(ephemeral_profile_owner_pid)
            .is_some_and(process_is_alive);
        if !owner_alive
            && path.is_dir()
            && path.join(EPHEMERAL_PROFILE_SENTINEL).exists()
            && verify_safe_ephemeral_delete(base_dir, &path).is_ok()
            && fs::remove_dir_all(&path).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

/// Spawns a background thread to sweep orphaned ephemeral preview profiles without blocking startup.
pub fn spawn_async_ephemeral_orphan_sweep(base_dir: PathBuf) {
    std::thread::spawn(move || {
        let _ = sweep_orphaned_ephemeral_profiles(&base_dir);
    });
}

/// Removes an ephemeral preview profile directory on a background retry-reaper thread so closing
/// a preview instance never blocks the Win32 UI thread while WebView2 releases `EBWebView/` handles.
pub fn schedule_ephemeral_profile_cleanup(base_dir: PathBuf, target: PathBuf) {
    if verify_safe_ephemeral_delete(&base_dir, &target).is_err() {
        return;
    }
    std::thread::spawn(move || {
        for delay_ms in [0u64, 100, 200, 400, 800, 1500] {
            if delay_ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            if verify_safe_ephemeral_delete(&base_dir, &target).is_err() {
                return;
            }
            if !target.exists() || fs::remove_dir_all(&target).is_ok() {
                return;
            }
        }
    });
}

/// Builds WebView2 additional browser args while preserving wry defaults and omitting `--user-data-dir`
/// (WebView2 ignores `--user-data-dir` in args; use `WebviewWindowBuilder::data_directory`).
/// Passing `debug_port = None` (required in production) exposes no TCP debug port.
pub fn preview_browser_args(debug_port: Option<u16>) -> String {
    match debug_port {
        Some(port) => format!("{OCCLUSION_SAFE_ARGS} --remote-debugging-port={port}"),
        None => OCCLUSION_SAFE_ARGS.to_string(),
    }
}

/// Production WebView2 browser args: preserves wry defaults with zero TCP debug port.
pub fn production_preview_browser_args() -> String {
    preview_browser_args(None)
}

/// Logical and optional integer physical coordinates placing the embedded preview child webview inside the main window.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct PreviewBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default, rename = "physicalX")]
    pub physical_x: Option<i32>,
    #[serde(default, rename = "physicalY")]
    pub physical_y: Option<i32>,
    #[serde(default, rename = "physicalWidth")]
    pub physical_width: Option<u32>,
    #[serde(default, rename = "physicalHeight")]
    pub physical_height: Option<u32>,
    #[serde(default, rename = "bottomLeftRadius")]
    pub bottom_left_radius: Option<f64>,
    #[serde(default, rename = "bottomRightRadius")]
    pub bottom_right_radius: Option<f64>,
}

/// Verifies a capability JSON document never grants permissions to `preview` or wildcard `*` (Invariant I3).
pub fn assert_capability_excludes_preview(capability_json: &str) -> Result<(), String> {
    let val: Value = serde_json::from_str(capability_json)
        .map_err(|e| format!("invalid capability JSON: {e}"))?;
    let windows = val.get("windows").and_then(|v| v.as_array());
    let webviews = val.get("webviews").and_then(|v| v.as_array());
    if windows.is_none() && webviews.is_none() {
        return Err("capability JSON missing windows and webviews arrays".to_string());
    }
    for list in [windows, webviews].into_iter().flatten() {
        for entry in list {
            if let Some(label @ (PREVIEW_WINDOW_LABEL | "*")) = entry.as_str() {
                return Err(format!(
                    "capability must not grant permissions to '{label}'"
                ));
            }
        }
    }
    Ok(())
}

/// Audits every `.json` file under a capability directory, ensuring `preview` and `*` are absent.
pub fn assert_all_capabilities_exclude_preview(cap_dir: &Path) -> Result<(), String> {
    let entries = fs::read_dir(cap_dir).map_err(|err| {
        format!(
            "failed to read capabilities dir {}: {err}",
            cap_dir.display()
        )
    })?;
    let mut checked = 0usize;
    for entry in entries {
        let path = entry
            .map_err(|err| format!("failed to read capability entry: {err}"))?
            .path();
        if path.extension().is_some_and(|ext| ext == "json") {
            let raw = fs::read_to_string(&path)
                .map_err(|err| format!("failed to read {}: {err}", path.display()))?;
            assert_capability_excludes_preview(&raw)?;
            checked += 1;
        }
    }
    if checked == 0 {
        return Err("no capability JSON files found to audit".to_string());
    }
    Ok(())
}

fn normalize_path_for_compare(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        let s = component.as_os_str().to_string_lossy();
        #[cfg(windows)]
        let lowered = s.to_ascii_lowercase();
        #[cfg(not(windows))]
        let lowered = s.into_owned();
        if lowered != "." {
            normalized.push(lowered);
        }
    }
    normalized
}

/// Ensures the preview WebView2 data directory is non-empty and strictly disjoint from the main shell directory.
pub fn validate_preview_data_directory(main_dir: &Path, preview_dir: &Path) -> Result<(), String> {
    if main_dir.as_os_str().is_empty() || preview_dir.as_os_str().is_empty() {
        return Err("data directory path must not be empty".to_string());
    }
    let main_norm = normalize_path_for_compare(main_dir);
    let preview_norm = normalize_path_for_compare(preview_dir);
    if main_norm == preview_norm {
        return Err("preview user-data directory must not match main".to_string());
    }
    if preview_norm.starts_with(&main_norm) || main_norm.starts_with(&preview_norm) {
        return Err("preview user-data directory must not nest with main".to_string());
    }
    Ok(())
}

/// Returns true only for non-shell `http`/`https` preview origins.
pub fn is_allowed_preview_url(raw: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(raw) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "tauri.localhost" || host_lower.ends_with(".tauri.localhost") {
        return false;
    }
    if matches!(host_lower.as_str(), "localhost" | "127.0.0.1" | "[::1]")
        && parsed.port() == Some(1420)
    {
        return false;
    }
    true
}

/// Declarative proof flags required before preview automation can unlock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IsolationProof {
    pub separate_user_data_dir: bool,
    pub zero_capabilities: bool,
    pub no_debug_port: bool,
    pub no_app_global_debug_flag: bool,
    pub brokered_pipe_only: bool,
}

/// Result of checking every packaged isolation requirement (R1–R2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IsolationVerdict {
    Proven,
    Blocked(Vec<&'static str>),
}

/// Evaluates whether all five preview isolation requirements hold; any missing check fails closed (`Blocked`).
pub fn evaluate_isolation_verdict(proof: &IsolationProof) -> IsolationVerdict {
    let mut missing = Vec::new();
    if !proof.separate_user_data_dir {
        missing.push("separate_user_data_dir");
    }
    if !proof.zero_capabilities {
        missing.push("zero_capabilities");
    }
    if !proof.no_debug_port {
        missing.push("no_debug_port");
    }
    if !proof.no_app_global_debug_flag {
        missing.push("no_app_global_debug_flag");
    }
    if !proof.brokered_pipe_only {
        missing.push("brokered_pipe_only");
    }
    if missing.is_empty() {
        IsolationVerdict::Proven
    } else {
        IsolationVerdict::Blocked(missing)
    }
}

/// Narrow injectable backend for the platform-specific preview-window operations.
///
/// All isolation decisions (URL filtering, data-directory validation, argument
/// checks, fail-closed verdict) live in the generic helpers below and are
/// platform-independent. The Windows implementation is a thin adapter over
/// Tauri/WebView2; tests inject a deterministic fake so no real window is needed.
pub trait PreviewWindowBackend {
    /// Returns true when an isolated `"preview"` window already exists.
    fn has_existing_window(&self) -> bool;
    /// Builds the isolated preview window for the given canonical URL, data dir and args.
    fn build_window(&self, url: &str, preview_dir: &Path, args: &str) -> Result<(), String>;
    /// Invokes a CDP method against the isolated preview target.
    fn call_cdp(&self, method: &str, params_json: &str) -> Result<String, String>;
    /// Subscribes to a CDP event and forwards `(event, payload)` pairs to `tx`.
    fn subscribe_event(
        &self,
        event_name: &str,
        tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
    ) -> Result<(), String>;
}

/// Platform-independent precondition checks shared by the real and fake window paths.
fn ensure_preview_preconditions(
    initial_url: &str,
    main_data_dir: &Path,
    preview_base_dir: &Path,
) -> Result<(String, PathBuf, String), String> {
    if !is_allowed_preview_url(initial_url) {
        return Err("forbidden_target".to_string());
    }
    let parsed_url = tauri::Url::parse(initial_url)
        .map_err(|_| "forbidden_target".to_string())?
        .to_string();
    let preview_dir = preview_data_directory(preview_base_dir);
    validate_preview_data_directory(main_data_dir, &preview_dir)?;
    let args = production_preview_browser_args();
    if args.contains("--remote-debugging-port") {
        return Err("automation_blocked".to_string());
    }
    Ok((parsed_url, preview_dir, args))
}

/// Ensures an isolated preview window through an injectable backend, preserving
/// every fail-closed check before the backend is ever consulted.
pub fn ensure_isolated_preview_window_with(
    backend: &dyn PreviewWindowBackend,
    initial_url: &str,
    main_data_dir: &Path,
    preview_base_dir: &Path,
) -> Result<(), String> {
    let (url, preview_dir, args) =
        ensure_preview_preconditions(initial_url, main_data_dir, preview_base_dir)?;
    if backend.has_existing_window() {
        return Ok(());
    }
    backend.build_window(&url, &preview_dir, &args)
}

/// Creates or returns the isolated native `"preview"` WebView2 child webview inside `"main"`
/// with a separate data folder, zero Tauri capabilities, devtools disabled, and no TCP debug port.
#[cfg(windows)]
pub fn ensure_isolated_preview_window(
    app: &tauri::AppHandle,
    initial_url: &str,
    main_data_dir: &Path,
    preview_base_dir: &Path,
    bounds: Option<PreviewBounds>,
) -> Result<tauri::Webview, String> {
    use tauri::Manager;

    let (url, preview_dir, args) =
        ensure_preview_preconditions(initial_url, main_data_dir, preview_base_dir)?;
    if let Some(existing) = app.get_webview(PREVIEW_WINDOW_LABEL) {
        return Ok(existing);
    }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| "main window unavailable".to_string())?;
    let parsed_url = tauri::Url::parse(&url).map_err(|_| "forbidden_target".to_string())?;
    let builder = tauri::WebviewBuilder::new(
        PREVIEW_WINDOW_LABEL,
        tauri::WebviewUrl::External(parsed_url),
    )
    .data_directory(preview_dir)
    .additional_browser_args(&args)
    .devtools(false);
    let resolved = bounds.unwrap_or(PreviewBounds {
        x: 600.0,
        y: 120.0,
        width: 560.0,
        height: 600.0,
        physical_x: None,
        physical_y: None,
        physical_width: None,
        physical_height: None,
        bottom_left_radius: None,
        bottom_right_radius: None,
    });
    main_window
        .add_child(
            builder,
            tauri::LogicalPosition::new(resolved.x.max(0.0), resolved.y.max(0.0)),
            tauri::LogicalSize::new(resolved.width.max(1.0), resolved.height.max(1.0)),
        )
        .map_err(|err| format!("failed to build isolated preview webview: {err}"))
}

/// Real Windows WebView2 CDP backend executing `ICoreWebView2::CallDevToolsProtocolMethod`
/// and `GetDevToolsProtocolEventReceiver` strictly inside the isolated `"preview"` child webview.
#[cfg(windows)]
pub struct WebView2CdpBackend {
    webview: tauri::Webview,
}

#[cfg(windows)]
impl WebView2CdpBackend {
    pub fn new(webview: tauri::Webview) -> Self {
        Self { webview }
    }

    /// Subscribes to a named CDP event via `ICoreWebView2::GetDevToolsProtocolEventReceiver`.
    pub fn subscribe_devtools_event(
        &self,
        event_name: &str,
        tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
    ) -> Result<(), String> {
        PreviewWindowBackend::subscribe_event(self, event_name, tx)
    }

    /// Calls a CDP method against the isolated preview WebView2 target.
    pub fn call_devtools_protocol_method(
        &self,
        method: &str,
        params_json: &str,
    ) -> Result<String, String> {
        PreviewWindowBackend::call_cdp(self, method, params_json)
    }
}

#[cfg(windows)]
impl PreviewWindowBackend for WebView2CdpBackend {
    fn has_existing_window(&self) -> bool {
        true
    }

    fn build_window(&self, _url: &str, _preview_dir: &Path, _args: &str) -> Result<(), String> {
        Err("automation_blocked".to_string())
    }

    fn subscribe_event(
        &self,
        event_name: &str,
        tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
    ) -> Result<(), String> {
        self.subscribe_event_real(event_name, tx)
    }

    fn call_cdp(&self, method: &str, params_json: &str) -> Result<String, String> {
        self.call_cdp_real(method, params_json)
    }
}

#[cfg(windows)]
impl WebView2CdpBackend {
    fn subscribe_event_real(
        &self,
        event_name: &str,
        tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
    ) -> Result<(), String> {
        use std::sync::mpsc;
        use webview2_com::{take_pwstr, CoTaskMemPWSTR, DevToolsProtocolEventReceivedEventHandler};

        let event_owned = event_name.to_string();
        let event_for_cb = event_owned.clone();
        let (done_tx, done_rx) = mpsc::channel::<Result<(), String>>();
        self.webview
            .with_webview(move |webview| {
                let res = (|| -> Result<(), String> {
                    // SAFETY: Called on WebView2's owning UI thread inside `with_webview`.
                    unsafe {
                        let core = webview
                            .controller()
                            .CoreWebView2()
                            .map_err(|e| format!("CoreWebView2 unavailable: {e}"))?;
                        let name_w = CoTaskMemPWSTR::from(event_owned.as_str());
                        let receiver = core
                            .GetDevToolsProtocolEventReceiver(*name_w.as_ref().as_pcwstr())
                            .map_err(|e| format!("GetDevToolsProtocolEventReceiver failed: {e}"))?;
                        let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                            move |_sender, args| {
                                if let Some(args) = args {
                                    let mut json_pwstr = CoTaskMemPWSTR::from("").take();
                                    if args.ParameterObjectAsJson(&mut json_pwstr).is_ok() {
                                        let payload = take_pwstr(json_pwstr);
                                        let _ = tx.send((event_for_cb.clone(), payload));
                                    }
                                }
                                Ok(())
                            },
                        ));
                        let mut token = 0i64;
                        receiver
                            .add_DevToolsProtocolEventReceived(&handler, &mut token)
                            .map_err(|e| {
                                format!("add_DevToolsProtocolEventReceived failed: {e}")
                            })?;
                    }
                    Ok(())
                })();
                let _ = done_tx.send(res);
            })
            .map_err(|err| format!("with_webview failed: {err}"))?;

        done_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "devtools event subscription timed out".to_string())?
    }

    fn call_cdp_real(&self, method: &str, params_json: &str) -> Result<String, String> {
        use std::sync::mpsc;
        use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

        let method_owned = method.to_string();
        let params_owned = params_json.to_string();
        let (tx, rx) = mpsc::channel::<Result<String, String>>();

        self.webview
            .with_webview(move |webview| {
                // SAFETY: Called on WebView2's owning UI thread inside `with_webview`.
                let invoke_res = unsafe {
                    let core = match webview.controller().CoreWebView2() {
                        Ok(c) => c,
                        Err(e) => {
                            let _ = tx.send(Err(format!("CoreWebView2 unavailable: {e}")));
                            return;
                        }
                    };
                    let method_w = CoTaskMemPWSTR::from(method_owned.as_str());
                    let params_w = CoTaskMemPWSTR::from(params_owned.as_str());
                    let cb_tx = tx.clone();
                    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                        move |hr_res, json_str| {
                            let reply = match hr_res {
                                Ok(()) => Ok(if json_str.is_empty() {
                                    "{}".to_string()
                                } else {
                                    json_str
                                }),
                                Err(e) => Err(format!("CDP method error: {e}")),
                            };
                            let _ = cb_tx.send(reply);
                            Ok(())
                        },
                    ));
                    core.CallDevToolsProtocolMethod(
                        *method_w.as_ref().as_pcwstr(),
                        *params_w.as_ref().as_pcwstr(),
                        &handler,
                    )
                };
                if let Err(err) = invoke_res {
                    let _ = tx.send(Err(format!("CallDevToolsProtocolMethod failed: {err}")));
                }
            })
            .map_err(|err| format!("with_webview failed: {err}"))?;

        rx.recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| "CallDevToolsProtocolMethod timed out".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn default_capability_excludes_preview_and_wildcard() {
        let raw = include_str!("../capabilities/default.json");
        assert_capability_excludes_preview(raw).expect("default capability must exclude preview");
    }

    #[test]
    fn capability_checker_rejects_preview_and_wildcard() {
        assert!(assert_capability_excludes_preview(r#"{"windows":["main","preview"]}"#).is_err());
        assert!(assert_capability_excludes_preview(r#"{"windows":["*"]}"#).is_err());
    }

    #[test]
    fn preview_args_preserve_wry_defaults_and_distinct_data_dir() {
        let dir = preview_data_directory(Path::new(r"C:\Users\me\AppData\Local\Usagii"));
        assert!(dir.ends_with("preview-webview2"));
        let args = preview_browser_args(None);
        assert!(args.contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"));
        assert!(!args.contains("--user-data-dir"));
        assert!(!args.contains("--remote-debugging-port"));
    }

    #[test]
    fn webviews_disable_native_occlusion_to_avoid_black_refocus_flash() {
        // One --disable-features flag only: Chromium honours just the last one.
        let args = preview_browser_args(None);
        assert_eq!(args.matches("--disable-features").count(), 1);
        assert!(args.contains("CalculateNativeWinOcclusion"));
        let conf: Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        let main_args = conf["app"]["windows"][0]["additionalBrowserArgs"]
            .as_str()
            .expect("main window additionalBrowserArgs");
        assert_eq!(main_args, OCCLUSION_SAFE_ARGS);
    }

    #[test]
    fn isolation_verdict_and_url_filter_fail_closed() {
        let proven = IsolationProof {
            separate_user_data_dir: true,
            zero_capabilities: true,
            no_debug_port: true,
            no_app_global_debug_flag: true,
            brokered_pipe_only: true,
        };
        assert_eq!(
            evaluate_isolation_verdict(&proven),
            IsolationVerdict::Proven
        );
        assert!(!is_allowed_preview_url("http://tauri.localhost/"));
        assert!(!is_allowed_preview_url("http://localhost:1420/"));
        assert!(is_allowed_preview_url("http://127.0.0.1:4173/"));
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("usagii-preview-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp capabilities dir");
        dir
    }

    #[test]
    fn preview_browser_args_exposes_debug_port_only_when_explicitly_requested() {
        let debug = preview_browser_args(Some(9333));
        assert!(debug.contains("--remote-debugging-port=9333"));
        let prod = production_preview_browser_args();
        assert!(prod.contains(WRY_DEFAULT_ARGS));
        assert!(!prod.contains("--remote-debugging-port"));
        assert!(!prod.contains("--user-data-dir"));
    }

    #[test]
    fn capability_audit_covers_dir_errors_and_rejections() {
        // Malformed JSON -> parse error branch.
        assert!(assert_capability_excludes_preview("not json").is_err());
        // Missing windows array -> missing-array branch.
        assert!(assert_capability_excludes_preview(r#"{"other":[]}"#).is_err());
        // Preview and wildcard entries -> rejection message branches.
        assert!(assert_capability_excludes_preview(r#"{"windows":["preview"]}"#).is_err());
        assert!(assert_capability_excludes_preview(r#"{"windows":["*"]}"#).is_err());
        assert!(
            assert_capability_excludes_preview(r#"{"windows":[],"webviews":["preview"]}"#).is_err()
        );
        assert!(assert_capability_excludes_preview(r#"{"windows":[],"webviews":["*"]}"#).is_err());
        // Clean document -> success path.
        assert!(assert_capability_excludes_preview(r#"{"windows":["main"]}"#).is_ok());
        assert!(
            assert_capability_excludes_preview(r#"{"windows":[],"webviews":["main"]}"#).is_ok()
        );

        // Missing directory -> read_dir error branch.
        assert!(
            assert_all_capabilities_exclude_preview(&temp_dir("missing-cap-dir").join("nope"))
                .is_err()
        );

        // Directory with no JSON -> empty-audit error branch.
        let empty = temp_dir("empty-cap-dir");
        assert!(assert_all_capabilities_exclude_preview(&empty).is_err());

        // Directory containing a rejecting JSON -> propagated rejection.
        let bad = temp_dir("bad-cap-dir");
        fs::write(bad.join("cap.json"), r#"{"windows":["preview"]}"#).expect("write capability");
        assert!(assert_all_capabilities_exclude_preview(&bad).is_err());

        // Directory containing a clean JSON -> success path.
        let good = temp_dir("good-cap-dir");
        fs::write(good.join("cap.json"), r#"{"windows":["main"]}"#).expect("write capability");
        assert!(assert_all_capabilities_exclude_preview(&good).is_ok());
    }

    #[test]
    fn data_directory_and_url_filters_cover_all_rejection_branches() {
        assert!(validate_preview_data_directory(Path::new(""), Path::new("preview")).is_err());
        assert!(validate_preview_data_directory(Path::new("main"), Path::new("")).is_err());
        assert!(validate_preview_data_directory(Path::new("same"), Path::new("same")).is_err());
        assert!(
            validate_preview_data_directory(Path::new("app"), Path::new("app/preview")).is_err()
        );
        assert!(
            validate_preview_data_directory(Path::new("app/preview"), Path::new("app")).is_err()
        );
        assert!(
            validate_preview_data_directory(Path::new("app/main"), Path::new("app/preview"))
                .is_ok()
        );

        // URL filter: parse error, non-http scheme, missing host, shell-suffix and
        // loopback-shell-port branches, plus accepted origins.
        assert!(!is_allowed_preview_url("not a url"));
        assert!(!is_allowed_preview_url("file:///C:/Windows/win.ini"));
        assert!(!is_allowed_preview_url("http://"));
        assert!(!is_allowed_preview_url("https://main.tauri.localhost/"));
        assert!(!is_allowed_preview_url("http://[::1]:1420/"));
        assert!(is_allowed_preview_url("https://example.com/app"));
        assert!(is_allowed_preview_url("http://localhost:3000/dashboard"));
    }

    #[test]
    fn isolation_verdict_reports_every_missing_invariant() {
        let missing = evaluate_isolation_verdict(&IsolationProof {
            separate_user_data_dir: false,
            zero_capabilities: false,
            no_debug_port: false,
            no_app_global_debug_flag: false,
            brokered_pipe_only: false,
        });
        match missing {
            IsolationVerdict::Blocked(reasons) => assert_eq!(reasons.len(), 5),
            _ => panic!("fully missing proof must be blocked"),
        }
    }

    /// Deterministic fake: no Tauri window, no WebView2, no secrets or real targets.
    struct FakeWindowBackend {
        existing: bool,
        build_error: Option<String>,
        cdp_reply: String,
        subscribe_error: Option<String>,
        calls: std::cell::RefCell<Vec<String>>,
    }

    impl FakeWindowBackend {
        fn new() -> Self {
            Self {
                existing: false,
                build_error: None,
                cdp_reply: "{\"result\":\"ok\"}".to_string(),
                subscribe_error: None,
                calls: std::cell::RefCell::new(Vec::new()),
            }
        }
    }

    impl PreviewWindowBackend for FakeWindowBackend {
        fn has_existing_window(&self) -> bool {
            self.calls.borrow_mut().push("has_existing".to_string());
            self.existing
        }
        fn build_window(&self, url: &str, preview_dir: &Path, args: &str) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("build:{url}"));
            assert!(preview_dir.ends_with("preview-webview2"));
            assert!(!args.contains("--remote-debugging-port"));
            match &self.build_error {
                Some(err) => Err(err.clone()),
                None => Ok(()),
            }
        }
        fn call_cdp(&self, method: &str, params_json: &str) -> Result<String, String> {
            self.calls
                .borrow_mut()
                .push(format!("cdp:{method}:{params_json}"));
            Ok(self.cdp_reply.clone())
        }
        fn subscribe_event(
            &self,
            event_name: &str,
            _tx: tokio::sync::mpsc::UnboundedSender<(String, String)>,
        ) -> Result<(), String> {
            self.calls.borrow_mut().push(format!("event:{event_name}"));
            match &self.subscribe_error {
                Some(err) => Err(err.clone()),
                None => Ok(()),
            }
        }
    }

    fn main_and_preview_dirs() -> (PathBuf, PathBuf) {
        let base = PathBuf::from(r"C:\app");
        (base.join("main-webview2"), base)
    }

    #[test]
    fn injectable_window_path_builds_only_after_all_checks_pass() {
        let (main, preview_base) = main_and_preview_dirs();
        let backend = FakeWindowBackend::new();
        ensure_isolated_preview_window_with(&backend, "https://example.com/", &main, &preview_base)
            .expect("valid origin must build through the injected backend");
        let calls = backend.calls.borrow();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0], "has_existing");
        assert!(calls[1].starts_with("build:"));
    }

    #[test]
    fn injectable_window_path_reuses_existing_window() {
        let (main, preview_base) = main_and_preview_dirs();
        let mut backend = FakeWindowBackend::new();
        backend.existing = true;
        ensure_isolated_preview_window_with(&backend, "https://example.com/", &main, &preview_base)
            .expect("existing window must be reused");
        let calls = backend.calls.borrow();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0], "has_existing");
    }

    #[test]
    fn injectable_window_path_fails_closed_before_backend() {
        let (main, preview_base) = main_and_preview_dirs();
        for bad_url in [
            "http://tauri.localhost/",
            "not a url",
            "file:///C:/Windows/win.ini",
        ] {
            let backend = FakeWindowBackend::new();
            assert!(
                ensure_isolated_preview_window_with(&backend, bad_url, &main, &preview_base)
                    .is_err()
            );
            assert!(
                backend.calls.borrow().is_empty(),
                "backend must not be consulted for a forbidden target"
            );
        }
        let backend = FakeWindowBackend::new();
        assert!(ensure_isolated_preview_window_with(
            &backend,
            "https://example.com/",
            &preview_base,
            &preview_base
        )
        .is_err());
        assert!(
            backend.calls.borrow().is_empty(),
            "nested data dirs must fail before the backend"
        );
    }

    #[test]
    fn injectable_window_path_propagates_backend_build_failure() {
        let (main, preview_base) = main_and_preview_dirs();
        let mut backend = FakeWindowBackend::new();
        backend.build_error = Some("synthetic build failure".to_string());
        let err = ensure_isolated_preview_window_with(
            &backend,
            "https://example.com/",
            &main,
            &preview_base,
        )
        .expect_err("backend failure must propagate");
        assert_eq!(err, "synthetic build failure");
    }

    #[test]
    fn injectable_cdp_and_event_paths_cover_success_and_failure() {
        let backend = FakeWindowBackend::new();
        assert_eq!(
            backend
                .call_cdp("Runtime.evaluate", "{\"expression\":\"1+1\"}")
                .expect("cdp reply"),
            "{\"result\":\"ok\"}"
        );

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        backend
            .subscribe_event("Runtime.consoleAPICalled", tx)
            .expect("subscribe");
        let calls = backend.calls.borrow();
        assert!(calls
            .iter()
            .any(|c| c == "cdp:Runtime.evaluate:{\"expression\":\"1+1\"}"));
        assert!(calls.iter().any(|c| c == "event:Runtime.consoleAPICalled"));
        drop(calls);
        assert!(
            rx.try_recv().is_err(),
            "fake must not emit synthetic events"
        );

        let mut failing = FakeWindowBackend::new();
        failing.subscribe_error = Some("synthetic subscribe failure".to_string());
        let (tx2, _rx2) = tokio::sync::mpsc::unbounded_channel();
        assert_eq!(
            failing
                .subscribe_event("Runtime.consoleAPICalled", tx2)
                .unwrap_err(),
            "synthetic subscribe failure"
        );
    }

    #[test]
    fn sanitize_profile_id_blocks_traversal_and_windows_reserved_names() {
        for bad in [
            "",
            ".",
            "..",
            "../windows",
            "..\\system32",
            "foo/bar",
            "C:\\Users",
            "work\0null",
            "CON",
            "con",
            "NUL",
            "PRN",
            "AUX",
            "COM1",
            "lpt9",
            &"a".repeat(65),
        ] {
            assert!(
                sanitize_profile_id(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
        assert_eq!(
            sanitize_profile_id("work_profile-1").unwrap(),
            "work_profile-1"
        );
        assert_eq!(sanitize_profile_id("console").unwrap(), "console");
    }

    #[test]
    fn resolve_preview_profile_dir_is_deterministic_and_sweeps_only_ephemeral() {
        let base = std::env::temp_dir().join(format!(
            "usagii_preview_profiles_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);

        let p1 = resolve_preview_profile_dir(&base, "work", 1, false).unwrap();
        let p2 = resolve_preview_profile_dir(&base, "work", 99, false).unwrap();
        assert_eq!(p1, p2);
        assert_eq!(
            p1,
            preview_data_directory(&base).join("profiles").join("work")
        );

        let eph = resolve_preview_profile_dir(&base, "anon", 7, true).unwrap();
        fs::create_dir_all(&p1).unwrap();
        fs::create_dir_all(&eph).unwrap();
        fs::write(eph.join(EPHEMERAL_PROFILE_SENTINEL), b"1").unwrap();

        assert!(verify_safe_ephemeral_delete(&base, &eph).is_ok());
        assert!(verify_safe_ephemeral_delete(&base, &preview_data_directory(&base).join("profiles")).is_err());
        assert!(verify_safe_ephemeral_delete(&base, Path::new("/etc")).is_err());

        // An orphan left by a process that no longer exists.
        let dead_pid = u32::MAX - 3;
        let orphan = preview_data_directory(&base)
            .join("profiles")
            .join(format!("anon-ephemeral-{dead_pid}-7"));
        fs::create_dir_all(&orphan).unwrap();
        fs::write(orphan.join(EPHEMERAL_PROFILE_SENTINEL), b"1").unwrap();

        let swept = sweep_orphaned_ephemeral_profiles(&base);
        assert_eq!(swept, 1);
        assert!(!orphan.exists());
        // `eph` belongs to this (live) process and must survive the sweep.
        assert!(eph.exists());
        assert!(p1.exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn ephemeral_profile_owner_pid_parses_from_the_right() {
        assert_eq!(ephemeral_profile_owner_pid("anon-ephemeral-1234-7"), Some(1234));
        assert_eq!(
            ephemeral_profile_owner_pid("work-profile-1-ephemeral-42-99"),
            Some(42)
        );
        assert_eq!(ephemeral_profile_owner_pid("work"), None);
        assert_eq!(ephemeral_profile_owner_pid("anon-ephemeral-x-7"), None);
        assert_eq!(ephemeral_profile_owner_pid("anon-1234-7"), None);
        assert!(process_is_alive(std::process::id()));
        assert!(!process_is_alive(u32::MAX - 3));
    }
}
