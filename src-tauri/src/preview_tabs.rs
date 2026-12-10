//! S11.1 — pure per-tab registry and label rules (no WebView2, no Tauri runtime).
//!
//! M11 R1/R13: every tab is an isolated child webview labelled `preview-<n>`.
//! This module owns only bookkeeping: the real `add_child`/`hide`/`show`/`close`
//! calls land in S11.5. State transitions are explicit so tests can prove that
//! hiding a tab is not the same as destroying it.

use crate::preview_events::{emit_tab_event, PreviewEventKind, TabEventFields, TabEventState};
use tauri::webview::PageLoadEvent;

/// Events supplied by a tab's Tauri builder callbacks.
pub enum TabHookEvent<'a> {
    PageLoad(PageLoadEvent),
    TitleChanged(&'a str),
}

/// Maps Tauri callbacks to shell events using the sink's per-tab generation.
pub fn tab_event_hook(state: &TabEventState) -> impl Fn(&str, TabHookEvent<'_>) + '_ {
    move |label, event| {
        let (kind, fields) = match event {
            TabHookEvent::PageLoad(PageLoadEvent::Started) => {
                (PreviewEventKind::Started, TabEventFields::default())
            }
            TabHookEvent::PageLoad(PageLoadEvent::Finished) => {
                (PreviewEventKind::Completed, TabEventFields::default())
            }
            TabHookEvent::TitleChanged(title) => (
                PreviewEventKind::TitleChanged,
                TabEventFields {
                    title: Some(title.to_owned()),
                    ..Default::default()
                },
            ),
        };
        let _ = emit_tab_event(state, label, kind, fields);
    }
}

/// Hard cap enforced until S11.42 measures the packaged-app memory ceiling.
pub const MAX_PREVIEW_TABS: usize = 8;
const MAX_LABEL_CHARS: usize = 64;

/// True only for `preview-<digits>` with no other characters. Tauri's own label
/// rules allow more (`- / : _`), but the browser tab namespace is deliberately
/// narrower so capability tests can cover it with an exact prefix.
pub fn is_preview_tab_label(label: &str) -> bool {
    let Some(suffix) = label.strip_prefix("preview-") else {
        return false;
    };
    label.len() <= MAX_LABEL_CHARS
        && !suffix.is_empty()
        && suffix.bytes().all(|b| b.is_ascii_digit())
}

/// Returns true when a capability JSON string grants anything to a `preview-*`
/// label (exact `preview`, any `preview-<n>` tab, or wildcard `*`). Used by the
/// S11.4 capability test; the production audit in `preview.rs` is extended in a
/// later step, and this helper gives the M11 invariant an explicit test hook.
pub fn capability_grants_preview(capability_json: &str) -> bool {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(capability_json) else {
        return true; // malformed capability is treated as unsafe
    };
    for key in ["windows", "webviews"] {
        if let Some(list) = val.get(key).and_then(|v| v.as_array()) {
            for entry in list {
                if let Some(label) = entry.as_str() {
                    if label == "*" || label == "preview" || is_preview_tab_label(label) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Validates the caller of a future preview command: only the trusted `main`
/// webview/window may invoke commands, and only for a `preview-<n>` tab label.
/// Code-only errors; no capability or authority is granted here.
pub fn validate_command_caller(caller: &str, tab_label: &str) -> Result<(), String> {
    if caller != "main" {
        return Err("unauthorized_window".to_string());
    }
    if !is_preview_tab_label(tab_label) {
        return Err("forbidden_target".to_string());
    }
    Ok(())
}

/// Visibility of a registered tab. `Hidden` tabs are kept alive (R1/R11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabState {
    Visible,
    Hidden,
}

/// Pure bookkeeping record for one tab.
#[derive(Debug, Clone, PartialEq)]
pub struct TabRecord {
    pub label: String,
    pub url: String,
    pub state: TabState,
    /// Clamped (x, y, width, height) in logical pixels.
    pub bounds: (f64, f64, f64, f64),
    /// Optional rounded integer physical pixels `(x, y, width, height)` for deduplicated native bounds.
    pub physical_bounds: Option<(i32, i32, u32, u32)>,
    /// Bottom-left and bottom-right corner radii in logical pixels for container clipping.
    pub corner_radii: (f64, f64),
}

/// Ordered, active-tracking registry of preview tabs.
#[derive(Debug, Default)]
pub struct TabRegistry {
    order: Vec<String>,
    tabs: std::collections::BTreeMap<String, TabRecord>,
    next: usize,
    active: Option<String>,
    /// Incremented on every switch; feeds the fresh broker nonce.
    generation: u64,
}

impl TabRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.tabs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tabs.is_empty()
    }

    pub fn order(&self) -> &[String] {
        &self.order
    }

    pub fn active(&self) -> Option<&str> {
        self.active.as_deref()
    }

    /// Maximum tabs enforced by the legacy registry helper.
    pub fn capacity_hint(&self) -> usize {
        MAX_PREVIEW_TABS
    }

    /// Monotonic generation used to derive a fresh attach nonce on rebind.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn get(&self, label: &str) -> Option<&TabRecord> {
        self.tabs.get(label)
    }

    /// Allocates the next free `preview-<n>` label and creates a visible tab.
    pub fn open(&mut self, url: &str) -> Result<String, String> {
        if self.tabs.len() >= MAX_PREVIEW_TABS {
            return Err("too_many_tabs".to_string());
        }
        let label = loop {
            let candidate = format!("preview-{}", self.next);
            self.next += 1;
            if !self.tabs.contains_key(&candidate) {
                break candidate;
            }
        };
        self.insert(label.clone(), url)?;
        Ok(label)
    }

    /// Inserts a routed child tab (new-window popup) with its committed URL.
    pub fn insert_child(&mut self, label: String, url: &str) -> Result<(), String> {
        self.insert(label, url)
    }

    /// Inserts an already-chosen label; rejects duplicates by code.
    pub fn insert_duplicate(&mut self, label: &str) -> Result<(), String> {
        if self.tabs.contains_key(label) {
            return Err("already_exists".to_string());
        }
        self.insert(label.to_string(), "https://example.com/")
    }

    fn insert(&mut self, label: String, url: &str) -> Result<(), String> {
        if !is_preview_tab_label(&label) {
            return Err("forbidden_target".to_string());
        }
        if self.tabs.contains_key(&label) {
            return Err("already_exists".to_string());
        }
        self.tabs.insert(
            label.clone(),
            TabRecord {
                label: label.clone(),
                url: url.to_string(),
                state: TabState::Visible,
                bounds: (0.0, 0.0, 1.0, 1.0),
                physical_bounds: None,
                corner_radii: (23.0, 23.0),
            },
        );
        self.order.push(label.clone());
        self.active = Some(label);
        Ok(())
    }

    pub fn switch(&mut self, label: &str) -> Result<(), String> {
        if !self.tabs.contains_key(label) {
            return Err("unknown_target".to_string());
        }
        self.active = Some(label.to_string());
        self.generation += 1;
        Ok(())
    }

    /// Marks a tab hidden without destroying it (R1).
    pub fn hide(&mut self, label: &str) -> Result<(), String> {
        let record = self
            .tabs
            .get_mut(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        record.state = TabState::Hidden;
        Ok(())
    }

    pub fn show(&mut self, label: &str) -> Result<(), String> {
        let record = self
            .tabs
            .get_mut(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        record.state = TabState::Visible;
        Ok(())
    }

    pub fn set_bounds(
        &mut self,
        label: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    ) -> Result<(), String> {
        self.set_bounds_with_radii(label, x, y, width, height, None)
    }

    pub fn set_bounds_with_radii(
        &mut self,
        label: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        corner_radii: Option<(f64, f64)>,
    ) -> Result<(), String> {
        let record = self
            .tabs
            .get_mut(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        let clamp = |v: f64| {
            if v.is_finite() && v > 1.0 {
                v
            } else {
                1.0
            }
        };
        record.bounds = (clamp(x), clamp(y), clamp(width), clamp(height));
        if let Some((bl, br)) = corner_radii {
            let clean = |v: f64| if v.is_finite() && v >= 0.0 { v } else { 0.0 };
            record.corner_radii = (clean(bl), clean(br));
        }
        Ok(())
    }

    pub fn set_physical_bounds(
        &mut self,
        label: &str,
        physical_bounds: Option<(i32, i32, u32, u32)>,
    ) -> Result<(), String> {
        let record = self
            .tabs
            .get_mut(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        record.physical_bounds = physical_bounds.filter(|(_, _, w, h)| *w > 0 && *h > 0);
        Ok(())
    }

    /// Destroys a tab and returns its label; a new tab may reuse it.
    pub fn close(&mut self, label: &str) -> Result<String, String> {
        if !is_preview_tab_label(label) || !self.tabs.contains_key(label) {
            return Err("unknown_target".to_string());
        }
        self.tabs.remove(label);
        self.order.retain(|l| l != label);
        if self.active.as_deref() == Some(label) {
            self.active = self.order.last().cloned();
        }
        Ok(label.to_string())
    }
}

// ---- S11.13 command core (testable, no WebView2) -------------------------

/// A preview tab's state exposed to the main webview.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTabSnapshot {
    tab_id: String,
    label: String,
    url: String,
    title: String,
    favicon_url: Option<String>,
    loading: bool,
    generation: u64,
    can_go_back: bool,
    can_go_forward: bool,
}

fn tab_snapshot(record: &TabRecord) -> PreviewTabSnapshot {
    PreviewTabSnapshot {
        tab_id: record.label.clone(),
        label: record.label.clone(),
        url: record.url.clone(),
        title: String::new(),
        favicon_url: None,
        loading: false,
        // The registry generation tracks broker rebinds, not per-tab navigation.
        generation: 0,
        can_go_back: false,
        can_go_forward: false,
    }
}

/// The ordered tab snapshots and active tab ID exposed to the main webview.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabList {
    tabs: Vec<PreviewTabSnapshot>,
    active_tab_id: Option<String>,
}

/// Returns the main webview's current view of the tab registry.
pub fn tab_list(registry: &TabRegistry, caller: &str) -> Result<TabList, String> {
    if caller != "main" {
        return Err("unauthorized_window".to_string());
    }
    let tabs = registry
        .order()
        .iter()
        .map(|id| tab_snapshot(&registry.tabs[id]))
        .collect();
    Ok(TabList {
        tabs,
        active_tab_id: registry.active().map(str::to_owned),
    })
}

/// Opens a tab, honouring the caller-supplied cap rather than the old fixed
/// constant. Code-only errors: `forbidden_target`, `too_many_tabs`.
pub fn tab_open(registry: &mut TabRegistry, url: &str, max_tabs: usize) -> Result<String, String> {
    if !crate::preview::is_allowed_preview_url(url) {
        return Err("forbidden_target".to_string());
    }
    if registry.len() >= max_tabs {
        return Err("too_many_tabs".to_string());
    }
    // Allocate the lowest free `preview-<n>` so a closed label is reusable;
    // the caller's cap is authoritative (may exceed the legacy fixed cap).
    let n = (0..usize::MAX)
        .find(|n| !registry.tabs.contains_key(&format!("preview-{n}")))
        .ok_or_else(|| "too_many_tabs".to_string())?;
    let label = format!("preview-{n}");
    registry.insert(label.clone(), url)?;
    Ok(label)
}

/// Builds the child webview with the registered label, rolling back on failure.
pub fn tab_open_with_builder(
    registry: &mut TabRegistry,
    url: &str,
    max_tabs: usize,
    build: impl FnOnce(&str, &str) -> Result<(), String>,
) -> Result<String, String> {
    let previous_active = registry.active.clone();
    let label = tab_open(registry, url, max_tabs)?;
    if let Err(error) = build(&label, url) {
        registry.close(&label)?;
        registry.active = previous_active;
        return Err(error);
    }
    Ok(label)
}

/// Opens a child webview and returns the IPC snapshot of its registered tab.
pub fn tab_open_snapshot_with_builder(
    registry: &mut TabRegistry,
    url: &str,
    max_tabs: usize,
    build: impl FnOnce(&str, &str) -> Result<(), String>,
) -> Result<PreviewTabSnapshot, String> {
    let label = tab_open_with_builder(registry, url, max_tabs, build)?;
    Ok(tab_snapshot(&registry.tabs[&label]))
}

/// Opens a tab a page requested (COM new-window) and tells the shell, which
/// did not ask for it; `opener` is `None` for noopener requests.
pub fn tab_open_from_page(
    registry: &mut TabRegistry,
    opener: Option<&str>,
    url: &str,
    max_tabs: usize,
    build: impl FnOnce(&str, &str) -> Result<(), String>,
    events: Option<&TabEventState>,
) -> Result<String, String> {
    let label = tab_open_with_builder(registry, url, max_tabs, build)?;
    if let Some(state) = events {
        let snapshot = tab_snapshot(&registry.tabs[&label]);
        if let Ok(tab) = serde_json::to_value(&snapshot) {
            let fields = TabEventFields {
                tab: Some(tab),
                opener_tab_id: opener.map(str::to_owned),
                ..Default::default()
            };
            let _ = emit_tab_event(state, &label, PreviewEventKind::TabOpened, fields);
        }
    }
    Ok(label)
}

/// Closes a tab the shell did not ask to close and tells the shell.
pub fn tab_close_native(
    registry: &mut TabRegistry,
    tab_id: &str,
    events: Option<&TabEventState>,
) -> Result<(), String> {
    tab_close(registry, tab_id)?;
    if let Some(state) = events {
        let _ = emit_tab_event(
            state,
            tab_id,
            PreviewEventKind::TabClosed,
            TabEventFields::default(),
        );
    }
    Ok(())
}

/// Requests navigation without updating committed state before the webview reports it.
pub fn tab_navigate(
    registry: &TabRegistry,
    tab_id: &str,
    url: &str,
    navigate: impl FnOnce(&str, &str) -> Option<Result<(), String>>,
) -> Result<(), String> {
    crate::preview_com::validate_preview_navigation(tab_id, url)?;
    if registry.get(tab_id).is_none() {
        return Err("unknown_target".to_string());
    }
    navigate(tab_id, url)
        .ok_or_else(|| "unknown_target".to_string())?
        .map_err(|_| "operation_failed".to_string())
}

pub fn tab_close(registry: &mut TabRegistry, tab_id: &str) -> Result<(), String> {
    if !is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    registry.close(tab_id).map(|_| ())
}

/// Switches the active tab and requests a fresh broker binding through the
/// callback, which receives the new active id and a fresh nonce. The callback
/// is the only WebView2/Tauri touchpoint, so tests need no real window.
pub fn tab_switch(
    registry: &mut TabRegistry,
    tab_id: &str,
    rebind: &mut dyn FnMut(&str, &str),
) -> Result<(), String> {
    if !is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    // Draw the nonce before touching the registry, so an entropy failure changes nothing.
    let nonce = random_nonce("nonce-").map_err(|_| "operation_failed".to_string())?;
    registry.switch(tab_id)?;
    rebind(tab_id, &nonce);
    Ok(())
}

pub fn tab_bounds(
    registry: &mut TabRegistry,
    tab_id: &str,
    bounds: (f64, f64, f64, f64),
) -> Result<(), String> {
    tab_bounds_with_radii(registry, tab_id, bounds, None)
}

pub fn tab_bounds_with_radii(
    registry: &mut TabRegistry,
    tab_id: &str,
    bounds: (f64, f64, f64, f64),
    corner_radii: Option<(f64, f64)>,
) -> Result<(), String> {
    if !is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    if registry.get(tab_id).is_none() {
        return Err("unknown_target".to_string());
    }
    registry.set_bounds_with_radii(tab_id, bounds.0, bounds.1, bounds.2, bounds.3, corner_radii)
}

pub fn tab_visibility(
    registry: &mut TabRegistry,
    tab_id: &str,
    visible: bool,
) -> Result<(), String> {
    if !is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    if registry.get(tab_id).is_none() {
        return Err("unknown_target".to_string());
    }
    if visible {
        registry.show(tab_id)
    } else {
        registry.hide(tab_id)
    }
}

/// `prefix` followed by 128 bits from the OS CSPRNG as 32 lowercase hex digits.
///
/// Preview attach nonces gate `PreviewBroker::attach`, so they must be unguessable: never derive
/// them from the process id, a counter, the clock or `RandomState` hashes. Returns
/// `Err("nonce_unavailable")` (never panics) if the OS random source fails, so callers can refuse
/// the operation before changing any state.
pub(crate) fn random_nonce(prefix: &str) -> Result<String, &'static str> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "nonce_unavailable")?;
    let mut out = String::with_capacity(prefix.len() + 32);
    out.push_str(prefix);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    Ok(out)
}

/// Windows/Tauri real per-tab webview manager. The pure `TabRegistry` above
/// owns ordering and state; this adapter performs the actual `add_child`,
/// `hide`/`show`/`close` and `set_bounds` calls with the same isolation setup
/// as the single-tab `preview.rs` builder. No command handlers are wired here
/// (that is P1.3/P1.4) and no capability is granted to any `preview-*` label.
#[cfg(windows)]
pub struct TabWindowManager {
    app: tauri::AppHandle,
    base_dir: std::path::PathBuf,
}

#[cfg(windows)]
impl TabWindowManager {
    pub fn new(app: tauri::AppHandle, base_dir: std::path::PathBuf) -> Self {
        Self { app, base_dir }
    }

    /// Isolation checks must pass before creating the child webview.
    pub fn open_tab(&self, label: &str, url: &str) -> Result<(), String> {
        use tauri::Manager;

        if !crate::preview::is_allowed_preview_url(url) {
            return Err("forbidden_target".to_string());
        }
        let main_dir = self.base_dir.join("main-webview2");
        let preview_dir = crate::preview::preview_data_directory(&self.base_dir);
        crate::preview::validate_preview_data_directory(&main_dir, &preview_dir)?;
        let parsed = tauri::Url::parse(url).map_err(|_| "forbidden_target".to_string())?;
        let main_window = self
            .app
            .get_window("main")
            .ok_or_else(|| "main window unavailable".to_string())?;
        let page_load_app = self.app.clone();
        let title_app = self.app.clone();
        // Fresh per creation; preview_com rotates it on every top-level navigation.
        let relay_token = crate::preview_events::mint_relay_token(label)
            .ok_or_else(|| "forbidden_target".to_string())?;
        let builder = tauri::WebviewBuilder::new(label, tauri::WebviewUrl::External(parsed))
            .data_directory(preview_dir.clone())
            .additional_browser_args(&crate::preview::production_preview_browser_args())
            .devtools(false)
            .initialization_script(crate::preview_events::key_relay_script(&relay_token))
            .on_navigation(|target| crate::preview::is_allowed_preview_url(target.as_str()))
            .on_page_load(move |webview, payload| {
                if let Some(state) = page_load_app.try_state::<TabEventState>() {
                    tab_event_hook(state.inner())(
                        webview.label(),
                        TabHookEvent::PageLoad(payload.event()),
                    );
                }
            })
            .on_document_title_changed(move |webview, title| {
                if let Some(state) = title_app.try_state::<TabEventState>() {
                    tab_event_hook(state.inner())(
                        webview.label(),
                        TabHookEvent::TitleChanged(&title),
                    );
                }
            })
            .on_permission_request(|_webview, _kind| {
                // Deny every permission kind on preview tabs (camera, microphone,
                // geolocation and unknown) — fail closed (M11 A1.8).
                tauri::webview::PermissionResponse::Deny
            });
        let webview = main_window
            .add_child(
                builder,
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(1.0, 1.0),
            )
            .map_err(|err| format!("failed to build isolated preview webview: {err}"))?;
        // Lock uninitialized WebView2 canvas color to active theme `--ura-bg-canvas` so new tabs never flash.
        let (r, g, b) = self
            .app
            .try_state::<crate::webview2_bridge::WebView2BridgeState>()
            .map(|bridge| bridge.default_background_rgb())
            .unwrap_or((17, 16, 14));
        let _ = crate::webview2_bridge::apply_default_background_color(&webview, r, g, b);
        // Fail soft: a tab without live COM events still navigates safely.
        let _ = crate::preview_com::install_com_handlers(&webview);
        Ok(())
    }

    /// Hides a tab without destroying it (R1/R11).
    pub fn hide_tab(&self, registry: &mut TabRegistry, label: &str) -> Result<(), String> {
        use tauri::Manager;
        registry.hide(label)?;
        let webview = self
            .app
            .get_webview(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        webview.hide().map_err(|_| "operation_failed".to_string())
    }

    /// Shows a previously hidden tab.
    pub fn show_tab(&self, registry: &mut TabRegistry, label: &str) -> Result<(), String> {
        use tauri::Manager;
        registry.show(label)?;
        let record = registry
            .get(label)
            .map(|record| (record.bounds, record.corner_radii));
        let webview = self
            .app
            .get_webview(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        webview.show().map_err(|_| "operation_failed".to_string())?;
        #[cfg(windows)]
        {
            notify_webview_visible(&webview);
            if let Some((bounds, radii)) = record {
                apply_preview_corner_clip(&self.app, &webview, bounds, radii);
            }
        }
        Ok(())
    }

    /// Destroys a tab webview and releases its bookkeeping label.
    pub fn close_tab(&self, registry: &mut TabRegistry, label: &str) -> Result<(), String> {
        use tauri::Manager;
        let released = registry.close(label)?;
        crate::preview_events::forget_relay_token(&released);
        if let Some(webview) = self.app.get_webview(&released) {
            webview
                .close()
                .map_err(|_| "operation_failed".to_string())?;
        }
        Ok(())
    }

    /// Applies clamped bounds from the registry to a live tab webview.
    pub fn set_bounds(&self, registry: &mut TabRegistry, label: &str) -> Result<(), String> {
        use tauri::Manager;
        let record = registry
            .get(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        let bounds = record.bounds;
        let physical_bounds = record.physical_bounds;
        let corner_radii = record.corner_radii;
        registry.set_bounds(label, bounds.0, bounds.1, bounds.2, bounds.3)?;
        let webview = self
            .app
            .get_webview(label)
            .ok_or_else(|| "unknown_target".to_string())?;
        #[cfg(windows)]
        {
            let (px, py, pw, ph) = if let Some((px, py, pw, ph)) = physical_bounds {
                (px, py, pw as i32, ph as i32)
            } else {
                let scale = self
                    .app
                    .get_window("main")
                    .and_then(|win| win.scale_factor().ok())
                    .unwrap_or(1.0);
                (
                    (bounds.0 * scale).round() as i32,
                    (bounds.1 * scale).round() as i32,
                    (bounds.2 * scale).round().max(1.0) as i32,
                    (bounds.3 * scale).round().max(1.0) as i32,
                )
            };
            if let Some(bridge) = self
                .app
                .try_state::<crate::webview2_bridge::WebView2BridgeState>()
            {
                bridge.set_target_bounds(label, px, py, pw, ph);
                bridge.set_target_corner_radii(label, corner_radii);
                if bridge.is_target_swapped(label) {
                    let _ = crate::webview2_bridge::resize_parked_webview(&webview, &self.app);
                    return Ok(());
                }
            }
        }
        let rect = if let Some((px, py, pw, ph)) = physical_bounds {
            tauri::Rect {
                position: tauri::Position::Physical(tauri::PhysicalPosition::new(px, py)),
                size: tauri::Size::Physical(tauri::PhysicalSize::new(pw, ph)),
            }
        } else {
            tauri::Rect {
                position: tauri::Position::Logical(tauri::LogicalPosition::new(bounds.0, bounds.1)),
                size: tauri::Size::Logical(tauri::LogicalSize::new(bounds.2, bounds.3)),
            }
        };
        webview
            .set_bounds(rect)
            .map_err(|_| "operation_failed".to_string())?;
        #[cfg(windows)]
        apply_preview_corner_clip(&self.app, &webview, bounds, corner_radii);
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn notify_webview_visible(webview: &tauri::Webview) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn InvalidateRect(hwnd: *mut c_void, rect: *const c_void, erase: i32) -> i32;
    }

    let _ = webview.with_webview(|platform| unsafe {
        let _ = platform.controller().NotifyParentWindowPositionChanged();
        let mut hwnd = std::mem::zeroed();
        if platform.controller().ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
            InvalidateRect(hwnd.0, std::ptr::null(), 0);
        }
    });
}

#[cfg(windows)]
pub(crate) fn force_webview_viewport_sync(webview: &tauri::Webview) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    extern "system" {
        fn InvalidateRect(hwnd: *mut c_void, rect: *const c_void, erase: i32) -> i32;
    }

    let _ = webview.with_webview(|platform| unsafe {
        let controller = platform.controller();
        let _ = controller.NotifyParentWindowPositionChanged();
        let mut hwnd = std::mem::zeroed();
        if controller.ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
            InvalidateRect(hwnd.0, std::ptr::null(), 0);
        }
    });
}

#[cfg(windows)]
pub(crate) fn apply_preview_corner_clip(
    app: &tauri::AppHandle,
    webview: &tauri::Webview,
    bounds: (f64, f64, f64, f64),
    corner_radii: (f64, f64),
) {
    use tauri::Manager;

    let label = webview.label();
    let cutouts =
        if let Some(bridge) = app.try_state::<crate::webview2_bridge::WebView2BridgeState>() {
            bridge.set_target_corner_radii(label, corner_radii);
            bridge.active_cutouts(label)
        } else {
            Vec::new()
        };
    let scale = app
        .get_window("main")
        .and_then(|win| win.scale_factor().ok())
        .unwrap_or(1.0);
    let fallback_bounds = Some((
        (bounds.0 * scale).round() as i32,
        (bounds.1 * scale).round() as i32,
        (bounds.2 * scale).round().max(1.0) as i32,
        (bounds.3 * scale).round().max(1.0) as i32,
    ));
    let _ = crate::webview2_bridge::apply_window_region_for_webview(
        app,
        webview,
        fallback_bounds,
        corner_radii,
        &cutouts,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_nonce_is_128_bit_lowercase_hex_and_unpredictable() {
        let a = random_nonce("nonce-").expect("OS random source");
        let b = random_nonce("nonce-").expect("OS random source");
        assert_eq!(a.len(), "nonce-".len() + 32);
        assert!(a.starts_with("nonce-"));
        assert!(a["nonce-".len()..]
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
        assert_ne!(a, b, "two nonces must never repeat");
    }

    #[test]
    fn label_validator_rejects_main_and_wildcard() {
        assert!(is_preview_tab_label("preview-0"));
        assert!(!is_preview_tab_label("main"));
        assert!(!is_preview_tab_label("*"));
        assert!(!is_preview_tab_label("preview-a"));
    }

    #[test]
    fn preview_bounds_deserializes_with_optional_radii() {
        let minimal: crate::preview::PreviewBounds =
            serde_json::from_str(r#"{"x":10,"y":20,"width":300,"height":400}"#).unwrap();
        assert_eq!(minimal.bottom_left_radius, None);
        assert_eq!(minimal.bottom_right_radius, None);

        let with_radii: crate::preview::PreviewBounds = serde_json::from_str(
            r#"{"x":10,"y":20,"width":300,"height":400,"bottomLeftRadius":23,"bottomRightRadius":0}"#,
        )
        .unwrap();
        assert_eq!(with_radii.bottom_left_radius, Some(23.0));
        assert_eq!(with_radii.bottom_right_radius, Some(0.0));
    }
}
