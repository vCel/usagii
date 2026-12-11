//! S11.2 — narrow injectable WebView2 backend port for M11 preview tabs.
//!
//! Production will implement this trait with `with_webview` + `webview2-com` in
//! S11.6. Everything up to that step (and all contract tests) runs against the
//! deterministic fake, so no real WebView2 window is required. No validation is
//! weakened and no capability is granted by this module.

use crate::preview_broker::{BrokerPeer, CdpTransportBackend, PeerVerifier, PreviewCdpBroker};
use crate::preview_events::{emit_tab_event, PreviewEventKind, TabEventFields, TabEventState};
use crate::preview_tabs::{is_preview_tab_label, TabRegistry};
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

/// Validated shell-side input for the preview tab's viewport override.
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewDeviceMetrics {
    width: u32,
    height: u32,
    scale: f64,
    device_scale_factor: f64,
    mobile: bool,
    touch: bool,
    landscape: bool,
    #[serde(default)]
    screen_width: Option<u32>,
    #[serde(default)]
    screen_height: Option<u32>,
    #[serde(default)]
    position_x: Option<u32>,
    #[serde(default)]
    position_y: Option<u32>,
}

#[cfg(any(windows, test))]
fn device_emulation_calls(
    metrics: Option<&PreviewDeviceMetrics>,
) -> Result<[(&'static str, serde_json::Value); 4], String> {
    use serde_json::json;
    let (method, params, touch) = match metrics {
        None => ("Emulation.clearDeviceMetricsOverride", json!({}), false),
        Some(m) => {
            if !(160..=4320).contains(&m.width)
                || !(160..=4320).contains(&m.height)
                || !(0.0 < m.scale && m.scale <= 1.0)
                || !(0.5..=6.0).contains(&m.device_scale_factor)
            {
                return Err("unsupported".to_string());
            }
            let screen_w = m.screen_width.unwrap_or(m.width);
            let screen_h = m.screen_height.unwrap_or(m.height);
            if !(160..=8640).contains(&screen_w) || !(160..=8640).contains(&screen_h) {
                return Err("unsupported".to_string());
            }
            let pos_x = m.position_x.unwrap_or(0).min(8640);
            let pos_y = m.position_y.unwrap_or(0).min(8640);
            (
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width": m.width,
                    "height": m.height,
                    "screenWidth": screen_w,
                    "screenHeight": screen_h,
                    "positionX": pos_x,
                    "positionY": pos_y,
                    "scale": m.scale,
                    "deviceScaleFactor": m.device_scale_factor,
                    "mobile": m.mobile,
                    "screenOrientation": if m.landscape {
                        json!({ "type": "landscapePrimary", "angle": 90 })
                    } else {
                        json!({ "type": "portraitPrimary", "angle": 0 })
                    },
                }),
                m.touch,
            )
        }
    };
    let mouse_touch = if touch {
        json!({ "enabled": true, "configuration": "mobile" })
    } else {
        json!({ "enabled": false })
    };
    Ok([
        (method, params),
        (
            "Emulation.setPageScaleFactor",
            json!({ "pageScaleFactor": 1 }),
        ),
        (
            "Emulation.setTouchEmulationEnabled",
            json!({ "enabled": touch }),
        ),
        ("Emulation.setEmitTouchEventsForMouse", mouse_touch),
    ])
}

#[cfg(windows)]
pub(crate) fn apply_device_metrics(
    webview: tauri::Webview,
    metrics: Option<&PreviewDeviceMetrics>,
) -> Result<(), String> {
    let backend = crate::preview::WebView2CdpBackend::new(webview);
    for (method, params) in device_emulation_calls(metrics)? {
        backend
            .call_devtools_protocol_method(method, &params.to_string())
            .map_err(|_| "operation_failed".to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod device_metrics_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_fit_and_orientation_without_changing_page_zoom() {
        let metrics = serde_json::from_value(json!({
            "width": 844, "height": 390, "scale": 0.5, "deviceScaleFactor": 3,
            "mobile": true, "touch": true, "landscape": true,
        }))
        .unwrap();
        let [(method, params), (scale_method, scale_params), (touch_method, touch_params), (mouse_method, mouse_params)] =
            device_emulation_calls(Some(&metrics)).unwrap();
        assert_eq!(method, "Emulation.setDeviceMetricsOverride");
        assert_eq!(params["screenWidth"], 844);
        assert_eq!(params["screenHeight"], 390);
        assert_eq!(params["positionX"], 0);
        assert_eq!(params["positionY"], 0);
        assert_eq!(params["scale"], 0.5);
        assert_eq!(params["screenOrientation"]["type"], "landscapePrimary");
        assert_eq!(scale_method, "Emulation.setPageScaleFactor");
        assert_eq!(scale_params, json!({ "pageScaleFactor": 1 }));
        assert_eq!(touch_method, "Emulation.setTouchEmulationEnabled");
        assert_eq!(touch_params, json!({ "enabled": true }));
        assert_eq!(mouse_method, "Emulation.setEmitTouchEventsForMouse");
        assert_eq!(
            mouse_params,
            json!({ "enabled": true, "configuration": "mobile" })
        );
    }

    #[test]
    fn responsive_clears_metrics_and_touch_and_invalid_sizes_are_rejected() {
        let [(method, _), (scale_method, scale_params), (_, touch_params), (mouse_method, mouse_params)] =
            device_emulation_calls(None).unwrap();
        assert_eq!(method, "Emulation.clearDeviceMetricsOverride");
        assert_eq!(scale_method, "Emulation.setPageScaleFactor");
        assert_eq!(scale_params, json!({ "pageScaleFactor": 1 }));
        assert_eq!(touch_params, json!({ "enabled": false }));
        assert_eq!(mouse_method, "Emulation.setEmitTouchEventsForMouse");
        assert_eq!(mouse_params, json!({ "enabled": false }));
        let invalid = PreviewDeviceMetrics {
            width: 0,
            height: 390,
            scale: 1.0,
            device_scale_factor: 1.0,
            mobile: false,
            touch: false,
            landscape: false,
            screen_width: None,
            screen_height: None,
            position_x: None,
            position_y: None,
        };
        assert!(device_emulation_calls(Some(&invalid)).is_err());

        let centered = serde_json::from_value::<PreviewDeviceMetrics>(json!({
            "width": 390, "height": 844, "scale": 0.71, "deviceScaleFactor": 3,
            "mobile": true, "touch": true, "landscape": false,
            "screenWidth": 744, "screenHeight": 755, "positionX": 234, "positionY": 0,
        }))
        .unwrap();
        let [(c_method, c_params), _, _, _] = device_emulation_calls(Some(&centered)).unwrap();
        assert_eq!(c_method, "Emulation.setDeviceMetricsOverride");
        assert_eq!(c_params["width"], 390);
        assert_eq!(c_params["height"], 844);
        assert_eq!(c_params["screenWidth"], 744);
        assert_eq!(c_params["screenHeight"], 755);
        assert_eq!(c_params["positionX"], 234);
        assert_eq!(c_params["positionY"], 0);
    }
}

/// Profile whose browsing data the preview tabs share (M11 A1.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DataProfile {
    SharedPreview,
}

/// Availability reported by runtime COM interface detection (M11 A1.5/A1.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FeatureAvailability {
    Supported,
    Unsupported,
}

/// Observed WebView2 COM interface versions for one preview tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuntimeFeatureFlags {
    pub has_webview2_13: bool,
    pub has_webview2_15: bool,
    pub has_webview2_28: bool,
}

impl Default for RuntimeFeatureFlags {
    fn default() -> Self {
        Self {
            has_webview2_13: true,
            has_webview2_15: true,
            has_webview2_28: true,
        }
    }
}

/// Fail-soft runtime capabilities exposed to the UI for a preview tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFeatureSupport {
    pub favicon: FeatureAvailability,
    pub theme: FeatureAvailability,
    pub find: FeatureAvailability,
}

/// Maps probed WebView2 COM interface flags to explicit fail-soft support states.
pub fn detect_preview_features(flags: RuntimeFeatureFlags) -> PreviewFeatureSupport {
    let to_state = |available: bool| {
        if available {
            FeatureAvailability::Supported
        } else {
            FeatureAvailability::Unsupported
        }
    };
    PreviewFeatureSupport {
        favicon: to_state(flags.has_webview2_15),
        theme: to_state(flags.has_webview2_13),
        find: to_state(flags.has_webview2_28),
    }
}

/// Browsing-data kinds the overflow menu may clear.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DataKind {
    Cache,
    Cookies,
}

/// Permissions the browser chrome must deny for preview tabs (M11 A1.8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionKind {
    Camera,
    Microphone,
    Geolocation,
    Unknown,
}

/// A code-only command routed through the backend port.
#[derive(Debug, Clone, PartialEq)]
pub enum PreviewComCommand {
    CanGoBack,
    CanGoForward,
    GoBack,
    GoForward,
    Reload,
    Stop,
    Favicon,
    Find(String),
    ClearData,
    Theme(String),
    Zoom(f64),
    NewWindowRequested(String),
    Permission(PermissionKind),
    SubscribeEvents,
}

/// Backend operations needed by the preview chrome. All replies are code-only
/// strings; no URL, secret or raw error text crosses this boundary.
pub trait PreviewComPort {
    fn can_go_back(&self) -> bool;
    fn can_go_forward(&self) -> bool;
    fn go_back(&self) -> Result<(), String>;
    fn go_forward(&self) -> Result<(), String>;
    fn reload(&self) -> Result<(), String>;
    fn stop(&self) -> Result<(), String>;
    fn favicon(&self) -> Result<String, String>;
    fn find(&self, text: &str) -> Result<String, String>;
    fn clear_data(&self) -> Result<(), String>;
    fn set_theme(&self, theme: &str) -> Result<(), String>;
    fn set_zoom(&self, factor: f64) -> Result<(), String>;
    fn new_window_requested(&self, url: &str) -> Result<String, String>;
    fn permission(&self, kind: PermissionKind) -> Result<String, String>;
    fn subscribe_events(&self) -> Result<(), String>;
    /// Clears selected data kinds for a profile. Default keeps older impls
    /// (and their tests) compiling; the fake and real adapter override it.
    fn clear_profile_data(
        &self,
        _profile: DataProfile,
        _kinds: BTreeSet<DataKind>,
    ) -> Result<(), String> {
        Err("unsupported".to_string())
    }
    /// Creates a child preview tab through the backend; returns its label.
    /// Default keeps older impls compiling; the fake records opener linkage.
    fn create_child(&self, _opener: Option<&str>) -> Result<String, String> {
        Err("unsupported".to_string())
    }
    /// Reports which optional WebView2 COM interfaces are available at runtime.
    fn runtime_features(&self) -> PreviewFeatureSupport {
        detect_preview_features(RuntimeFeatureFlags::default())
    }
}

/// Dispatches a command to the port for the given tab, validating the label first.
pub fn call_preview_com(
    port: &dyn PreviewComPort,
    tab_label: &str,
    command: PreviewComCommand,
) -> Result<String, String> {
    if !is_preview_tab_label(tab_label) {
        return Err("forbidden_target".to_string());
    }
    match command {
        PreviewComCommand::CanGoBack => Ok(port.can_go_back().to_string()),
        PreviewComCommand::CanGoForward => Ok(port.can_go_forward().to_string()),
        PreviewComCommand::GoBack => port.go_back().map(|()| "ok".to_string()),
        PreviewComCommand::GoForward => port.go_forward().map(|()| "ok".to_string()),
        PreviewComCommand::Reload => port.reload().map(|()| "ok".to_string()),
        PreviewComCommand::Stop => port.stop().map(|()| "ok".to_string()),
        PreviewComCommand::Favicon => port.favicon(),
        PreviewComCommand::Find(text) => port.find(&text),
        PreviewComCommand::ClearData => port.clear_data().map(|()| "ok".to_string()),
        PreviewComCommand::Theme(theme) => port.set_theme(&theme).map(|()| "ok".to_string()),
        PreviewComCommand::Zoom(factor) => port.set_zoom(factor).map(|()| "ok".to_string()),
        PreviewComCommand::NewWindowRequested(url) => port.new_window_requested(&url),
        PreviewComCommand::Permission(kind) => port.permission(kind),
        PreviewComCommand::SubscribeEvents => port.subscribe_events().map(|()| "ok".to_string()),
    }
}

fn validate_active_navigation_target(tabs: &TabRegistry, tab_id: &str) -> Result<(), String> {
    if !is_preview_tab_label(tab_id) {
        return Err("forbidden_target".to_string());
    }
    if tabs.active() != Some(tab_id) {
        return Err("unknown_target".to_string());
    }
    Ok(())
}

fn run_navigation<'a>(
    tabs: &TabRegistry,
    tab_id: &str,
    available: bool,
    port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>,
    operation: impl FnOnce(&'a dyn PreviewComPort) -> Result<(), String>,
) -> Result<(), String> {
    validate_active_navigation_target(tabs, tab_id)?;
    if !available {
        return Err("operation_failed".to_string());
    }
    let port = port(tab_id).ok_or_else(|| "unknown_target".to_string())?;
    operation(port).map_err(|_| "operation_failed".to_string())
}

/// Goes back in the active tab using its trusted history state.
pub fn tab_back<'a>(
    tabs: &TabRegistry,
    tab_id: &str,
    can_go_back: bool,
    port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>,
) -> Result<(), String> {
    run_navigation(tabs, tab_id, can_go_back, port, PreviewComPort::go_back)
}

/// Goes forward in the active tab using its trusted history state.
pub fn tab_forward<'a>(
    tabs: &TabRegistry,
    tab_id: &str,
    can_go_forward: bool,
    port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>,
) -> Result<(), String> {
    run_navigation(
        tabs,
        tab_id,
        can_go_forward,
        port,
        PreviewComPort::go_forward,
    )
}

/// Reloads the active tab.
pub fn tab_reload<'a>(
    tabs: &TabRegistry,
    tab_id: &str,
    port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>,
) -> Result<(), String> {
    run_navigation(tabs, tab_id, true, port, PreviewComPort::reload)
}

/// Stops navigation in the active tab.
pub fn tab_stop<'a>(
    tabs: &TabRegistry,
    tab_id: &str,
    port: impl FnOnce(&str) -> Option<&'a dyn PreviewComPort>,
) -> Result<(), String> {
    run_navigation(tabs, tab_id, true, port, PreviewComPort::stop)
}

/// Reloads the active tab without using the cache, through its authenticated CDP broker.
pub fn tab_hard_reload<V: PeerVerifier, B: CdpTransportBackend>(
    tabs: &TabRegistry,
    tab_id: &str,
    broker: &PreviewCdpBroker<V, B>,
    peer: &BrokerPeer,
    session_handle: &str,
) -> Result<(), String> {
    validate_active_navigation_target(tabs, tab_id)?;
    broker
        .call_cdp(
            peer,
            tab_id,
            session_handle,
            "Page.reload",
            r#"{"ignoreCache":true}"#,
        )
        .map(|_| ())
        .map_err(|err| err.code.as_str().to_string())
}

/// Deterministic in-memory backend for contract tests. Records call names in order.
pub struct FakePreviewCom {
    calls: RefCell<Vec<&'static str>>,
    supported: RefCell<bool>,
    zoom_factors: RefCell<Vec<f64>>,
    clear_data_requests: RefCell<Vec<(DataProfile, BTreeSet<DataKind>)>>,
    created_children: RefCell<Vec<(String, Option<String>)>>,
    os_windows_created: RefCell<usize>,
    pending_events: RefCell<Vec<RawComEvent>>,
    can_go: RefCell<(bool, bool)>,
    features: RefCell<RuntimeFeatureFlags>,
}

impl FakePreviewCom {
    /// Queues a raw COM-level event for the next `pump_events`.
    pub fn push_event(&self, event: RawComEvent) {
        self.pending_events.borrow_mut().push(event);
    }

    /// Delivers queued events through the mapper, reading history state from
    /// this port exactly like the real `HistoryChanged` handler does.
    pub fn pump_events(&self, mapper: &ComEventMapper, state: &TabEventState) -> Vec<Option<u64>> {
        let events = std::mem::take(&mut *self.pending_events.borrow_mut());
        events
            .into_iter()
            .map(|event| {
                mapper.handle(state, event, || (self.can_go_back(), self.can_go_forward()))
            })
            .collect()
    }

    pub fn set_can_go(&self, back: bool, forward: bool) {
        *self.can_go.borrow_mut() = (back, forward);
    }

    pub fn zoom_factors(&self) -> Vec<f64> {
        self.zoom_factors.borrow().clone()
    }

    pub fn clear_data_requests(&self) -> Vec<(DataProfile, BTreeSet<DataKind>)> {
        self.clear_data_requests.borrow().clone()
    }

    pub fn created_children(&self) -> Vec<(String, Option<String>)> {
        self.created_children.borrow().clone()
    }

    pub fn os_windows_created(&self) -> usize {
        *self.os_windows_created.borrow()
    }
}

impl FakePreviewCom {
    pub fn new() -> Self {
        Self {
            calls: RefCell::new(Vec::new()),
            supported: RefCell::new(true),
            zoom_factors: RefCell::new(Vec::new()),
            clear_data_requests: RefCell::new(Vec::new()),
            created_children: RefCell::new(Vec::new()),
            os_windows_created: RefCell::new(0),
            pending_events: RefCell::new(Vec::new()),
            can_go: RefCell::new((true, true)),
            features: RefCell::new(RuntimeFeatureFlags::default()),
        }
    }

    pub fn set_supported(&self, supported: bool) {
        *self.supported.borrow_mut() = supported;
    }

    pub fn set_runtime_features(&self, flags: RuntimeFeatureFlags) {
        *self.features.borrow_mut() = flags;
    }

    pub fn calls(&self) -> Vec<&'static str> {
        self.calls.borrow().clone()
    }

    fn record(&self, name: &'static str) {
        self.calls.borrow_mut().push(name);
    }

    fn supported(&self) -> Result<(), String> {
        if *self.supported.borrow() {
            Ok(())
        } else {
            Err("unsupported".to_string())
        }
    }
}

impl Default for FakePreviewCom {
    fn default() -> Self {
        Self::new()
    }
}

impl PreviewComPort for FakePreviewCom {
    fn can_go_back(&self) -> bool {
        self.record("can_go_back");
        self.can_go.borrow().0
    }

    fn can_go_forward(&self) -> bool {
        self.record("can_go_forward");
        self.can_go.borrow().1
    }
    fn go_back(&self) -> Result<(), String> {
        self.record("go_back");
        Ok(())
    }
    fn go_forward(&self) -> Result<(), String> {
        self.record("go_forward");
        Ok(())
    }
    fn reload(&self) -> Result<(), String> {
        self.record("reload");
        Ok(())
    }
    fn stop(&self) -> Result<(), String> {
        self.record("stop");
        Ok(())
    }
    fn favicon(&self) -> Result<String, String> {
        self.record("favicon");
        self.supported()?;
        if !self.features.borrow().has_webview2_15 {
            return Err("unsupported".to_string());
        }
        Ok("https://example.com/favicon.ico".to_string())
    }
    fn find(&self, _text: &str) -> Result<String, String> {
        self.record("find");
        self.supported()?;
        if !self.features.borrow().has_webview2_28 {
            return Err("unsupported".to_string());
        }
        Ok("ok".to_string())
    }
    fn clear_data(&self) -> Result<(), String> {
        self.record("clear_data");
        self.supported()
    }
    fn set_theme(&self, _theme: &str) -> Result<(), String> {
        self.record("theme");
        self.supported()?;
        if !self.features.borrow().has_webview2_13 {
            return Err("unsupported".to_string());
        }
        Ok(())
    }
    fn set_zoom(&self, factor: f64) -> Result<(), String> {
        self.record("zoom");
        self.zoom_factors.borrow_mut().push(factor);
        self.supported()
    }
    fn new_window_requested(&self, _url: &str) -> Result<String, String> {
        self.record("new_window_requested");
        Ok("new_tab".to_string())
    }
    fn permission(&self, _kind: PermissionKind) -> Result<String, String> {
        self.record("permission");
        Ok("deny".to_string())
    }
    fn subscribe_events(&self) -> Result<(), String> {
        self.record("subscribe_events");
        Ok(())
    }

    fn clear_profile_data(
        &self,
        profile: DataProfile,
        kinds: BTreeSet<DataKind>,
    ) -> Result<(), String> {
        self.record("clear_profile_data");
        self.clear_data_requests.borrow_mut().push((profile, kinds));
        Ok(())
    }

    fn create_child(&self, opener: Option<&str>) -> Result<String, String> {
        self.record("create_child");
        let label = format!("preview-{}", self.created_children.borrow().len() + 1);
        self.created_children
            .borrow_mut()
            .push((label.clone(), opener.map(str::to_string)));
        Ok(label)
    }

    fn runtime_features(&self) -> PreviewFeatureSupport {
        detect_preview_features(*self.features.borrow())
    }
}

// ---- S11.47 COM event mapping (pure, WebView2-free) -----------------------

/// A raw WebView2 event as delivered to a tab's COM handler, already reduced
/// to plain data on the COM thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawComEvent {
    NavigationStarting,
    NavigationCompleted {
        is_success: bool,
        web_error_status: i32,
    },
    SourceChanged {
        url: String,
    },
    DocumentTitleChanged {
        title: String,
    },
    FaviconChanged {
        favicon_url: Option<String>,
    },
    HistoryChanged,
}

/// Maps one tab's raw COM events to schema-valid sink emissions. Every event
/// after a start reuses the sink's latest per-tab generation, so the Tauri
/// page-load hook and these handlers share one generation token.
pub struct ComEventMapper {
    tab_id: String,
    last_title: Mutex<Option<String>>,
}

impl ComEventMapper {
    pub fn new(tab_id: &str) -> Self {
        Self {
            tab_id: tab_id.to_string(),
            last_title: Mutex::new(None),
        }
    }

    /// Emits the mapped event; `can_go` is only consulted for history changes.
    pub fn handle(
        &self,
        state: &TabEventState,
        event: RawComEvent,
        can_go: impl FnOnce() -> (bool, bool),
    ) -> Option<u64> {
        let (kind, fields) = match event {
            RawComEvent::NavigationStarting => {
                (PreviewEventKind::Started, TabEventFields::default())
            }
            RawComEvent::NavigationCompleted {
                is_success: true, ..
            } => (PreviewEventKind::Completed, TabEventFields::default()),
            RawComEvent::NavigationCompleted {
                is_success: false,
                web_error_status,
            } => (
                PreviewEventKind::Failed,
                TabEventFields {
                    error_code: Some(web_error_code(web_error_status).to_string()),
                    ..Default::default()
                },
            ),
            RawComEvent::SourceChanged { url } => {
                if !crate::preview::is_allowed_preview_url(&url) {
                    return None;
                }
                (
                    PreviewEventKind::UrlChanged,
                    TabEventFields {
                        url: Some(url),
                        ..Default::default()
                    },
                )
            }
            RawComEvent::DocumentTitleChanged { title } => {
                let mut last = self.last_title.lock().unwrap_or_else(|e| e.into_inner());
                // The Tauri title hook already reports titles; only changes go out here.
                if last.as_deref() == Some(title.as_str()) {
                    return None;
                }
                *last = Some(title.clone());
                (
                    PreviewEventKind::TitleChanged,
                    TabEventFields {
                        title: Some(title),
                        ..Default::default()
                    },
                )
            }
            RawComEvent::FaviconChanged { favicon_url } => (
                PreviewEventKind::FaviconChanged,
                TabEventFields {
                    favicon_url: favicon_url
                        .filter(|url| crate::preview::is_allowed_preview_url(url)),
                    ..Default::default()
                },
            ),
            RawComEvent::HistoryChanged => {
                let (back, forward) = can_go();
                (
                    PreviewEventKind::HistoryChanged,
                    TabEventFields {
                        can_go_back: Some(back),
                        can_go_forward: Some(forward),
                        ..Default::default()
                    },
                )
            }
        };
        emit_tab_event(state, &self.tab_id, kind, fields)
    }
}

/// Raw `COREWEBVIEW2_WEB_ERROR_STATUS` values never reach the UI; every
/// failure collapses to one allowlisted code.
fn web_error_code(_web_error_status: i32) -> &'static str {
    "operation_failed"
}

/// The WebView2 side of one `NewWindowRequested` event.
pub trait NewWindowRequest {
    fn set_handled(&mut self);
    fn complete_deferral(&mut self);
}

/// Callback that creates a new `preview-<n>` child tab for a URL and returns
/// its label; the opener label is `None` for noopener requests.
pub type TabOpenerFn = dyn Fn(Option<&str>, &str) -> Result<String, String> + Send + Sync;

/// Borrowed opener for one routing call; unlike `TabOpenerFn` it need not be
/// thread-safe.
pub type OpenTabFn<'a> = dyn Fn(Option<&str>, &str) -> Result<String, String> + 'a;

/// Managed state holding the injected new-tab opener for COM handlers.
#[derive(Clone)]
pub struct NewTabOpener(Arc<TabOpenerFn>);

impl NewTabOpener {
    pub fn new(
        open: impl Fn(Option<&str>, &str) -> Result<String, String> + Send + Sync + 'static,
    ) -> Self {
        Self(Arc::new(open))
    }

    pub fn open(&self, opener: Option<&str>, url: &str) -> Result<String, String> {
        (self.0)(opener, url)
    }
}

/// Routes a COM `NewWindowRequested` into a child tab. WebView2's own window
/// is always suppressed first, and the deferral completes only after the tab
/// exists (or the request was refused), so no OS window is ever created.
pub fn route_com_new_window(
    source_label: &str,
    uri: &str,
    noopener: bool,
    request: &mut dyn NewWindowRequest,
    open: &OpenTabFn<'_>,
) -> Result<String, String> {
    request.set_handled();
    let result = validate_preview_navigation(source_label, uri).and_then(|()| {
        let opener = if noopener { None } else { Some(source_label) };
        open(opener, uri).map_err(|code| normalize_code(&code))
    });
    request.complete_deferral();
    result
}

const BROWSING_DATA_KINDS_CACHE_STORAGE: i32 = 0x10;
const BROWSING_DATA_KINDS_COOKIES: i32 = 0x40;
const BROWSING_DATA_KINDS_DISK_CACHE: i32 = 0x100;

/// `COREWEBVIEW2_BROWSING_DATA_KINDS` mask for the requested kinds.
pub fn browsing_data_kinds_mask(kinds: &BTreeSet<DataKind>) -> i32 {
    kinds.iter().fold(0, |mask, kind| {
        mask | match kind {
            DataKind::Cache => BROWSING_DATA_KINDS_DISK_CACHE | BROWSING_DATA_KINDS_CACHE_STORAGE,
            DataKind::Cookies => BROWSING_DATA_KINDS_COOKIES,
        }
    })
}

/// Real Windows WebView2 backend for one preview tab (M11 A1.1). Base history
/// operations use `ICoreWebView2` inside `with_webview`; advanced operations
/// (favicon, find, theme, clear-data) go through the already authenticated CDP
/// bridge, which lets older runtimes fail soft with `unsupported`. All calls
/// are code-only at this boundary: no secret or raw error text escapes.
/// `windows_core::BOOL` is repr(transparent) over i32; this local mirror
/// satisfies the COM ABI for the raw out-pointers below.
#[cfg(windows)]
#[repr(transparent)]
struct RawBool(i32);

#[cfg(windows)]
pub struct WebView2PreviewCom {
    webview: tauri::Webview,
}

#[cfg(windows)]
impl WebView2PreviewCom {
    pub fn new(webview: tauri::Webview) -> Self {
        Self { webview }
    }

    /// Runs a core COM operation on WebView2's owning UI thread. Returns
    /// `None` on any failure (no window, controller unavailable, COM error).
    fn core<T, F>(&self, f: F) -> Option<T>
    where
        F: FnOnce(&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> Option<T>
            + Send
            + 'static,
        T: Send + 'static,
    {
        use std::sync::mpsc;
        let (tx, rx) = mpsc::channel::<Option<T>>();
        self.webview
            .with_webview(move |webview| {
                // SAFETY: called on WebView2's owning UI thread inside with_webview.
                let result = unsafe {
                    webview
                        .controller()
                        .CoreWebView2()
                        .ok()
                        .and_then(|core| f(&core))
                };
                let _ = tx.send(result);
            })
            .ok()?;
        rx.recv_timeout(std::time::Duration::from_secs(5)).ok()?
    }

    /// Issues a CDP method through the existing authenticated broker path.
    fn cdp(&self, method: &str, params: &str) -> Result<String, String> {
        let backend = crate::preview::WebView2CdpBackend::new(self.webview.clone());
        backend.call_devtools_protocol_method(method, params)
    }
}

#[cfg(windows)]
impl PreviewComPort for WebView2PreviewCom {
    fn can_go_back(&self) -> bool {
        self.core(|core| unsafe {
            let mut value = RawBool(0);
            core.CanGoBack(&mut value as *mut RawBool as *mut _).ok()?;
            Some(value.0 != 0)
        })
        .unwrap_or(false)
    }

    fn can_go_forward(&self) -> bool {
        self.core(|core| unsafe {
            let mut value = RawBool(0);
            core.CanGoForward(&mut value as *mut RawBool as *mut _)
                .ok()?;
            Some(value.0 != 0)
        })
        .unwrap_or(false)
    }

    fn go_back(&self) -> Result<(), String> {
        self.core(|core| unsafe { core.GoBack().ok() })
            .ok_or_else(|| "operation_failed".to_string())
    }

    fn go_forward(&self) -> Result<(), String> {
        self.core(|core| unsafe { core.GoForward().ok() })
            .ok_or_else(|| "operation_failed".to_string())
    }

    fn reload(&self) -> Result<(), String> {
        self.core(|core| unsafe { core.Reload().ok() })
            .ok_or_else(|| "operation_failed".to_string())
    }

    fn stop(&self) -> Result<(), String> {
        self.core(|core| unsafe { core.Stop().ok() })
            .ok_or_else(|| "operation_failed".to_string())
    }

    fn favicon(&self) -> Result<String, String> {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_15;
        use webview2_com::{take_pwstr, CoTaskMemPWSTR};
        use windows_core::Interface;

        // Feature-detect ICoreWebView2_15 and fail soft on older WebView2 runtimes.
        let uri = self.core(|core| unsafe {
            let core15 = core.cast::<ICoreWebView2_15>().ok()?;
            let mut raw = CoTaskMemPWSTR::from("").take();
            core15.FaviconUri(&mut raw).ok()?;
            Some(take_pwstr(raw))
        });
        uri.ok_or_else(|| "unsupported".to_string())
    }

    fn find(&self, text: &str) -> Result<String, String> {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_28;
        use windows_core::Interface;

        // Feature-detect ICoreWebView2_28::Find; older runtimes fail soft with
        // `unsupported` (mapped to `find_unsupported`).
        let supported = self.core(|core| unsafe {
            core.cast::<ICoreWebView2_28>()
                .ok()?
                .Find()
                .ok()
                .map(|_| ())
        });
        if supported.is_none() {
            return Err("unsupported".to_string());
        }
        let params = format!(
            "{{\"expression\":\"window.find({})\"}}",
            serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_string())
        );
        self.cdp("Runtime.evaluate", &params)
            .map(|_| "ok".to_string())
    }

    fn clear_data(&self) -> Result<(), String> {
        self.clear_profile_data(
            DataProfile::SharedPreview,
            BTreeSet::from([DataKind::Cache, DataKind::Cookies]),
        )
    }

    fn set_theme(&self, theme: &str) -> Result<(), String> {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
            COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
        };
        use windows_core::Interface;

        let scheme = match theme {
            "dark" => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
            "light" => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
            "auto" => COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
            _ => return Err("invalid_color_scheme".to_string()),
        };
        // Feature-detect ICoreWebView2_13::Profile; older runtimes fail soft.
        self.core(move |core| unsafe {
            let profile = core.cast::<ICoreWebView2_13>().ok()?.Profile().ok()?;
            profile.SetPreferredColorScheme(scheme).ok()
        })
        .ok_or_else(|| "unsupported".to_string())
    }

    fn runtime_features(&self) -> PreviewFeatureSupport {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_13, ICoreWebView2_15, ICoreWebView2_28,
        };
        use windows_core::Interface;

        let flags = self
            .core(|core| {
                Some(RuntimeFeatureFlags {
                    has_webview2_13: core.cast::<ICoreWebView2_13>().is_ok(),
                    has_webview2_15: core.cast::<ICoreWebView2_15>().is_ok(),
                    has_webview2_28: core.cast::<ICoreWebView2_28>().is_ok(),
                })
            })
            .unwrap_or(RuntimeFeatureFlags {
                has_webview2_13: false,
                has_webview2_15: false,
                has_webview2_28: false,
            });
        detect_preview_features(flags)
    }

    fn set_zoom(&self, factor: f64) -> Result<(), String> {
        if !(0.5..=2.0).contains(&factor) {
            return Err("unsupported".to_string());
        }
        self.cdp(
            "Emulation.setPageScaleFactor",
            &format!("{{\"pageScaleFactor\":{factor}}}"),
        )
        .map(|_| ())
    }

    fn new_window_requested(&self, url: &str) -> Result<String, String> {
        use tauri::Manager;
        // No live COM args here, so there is no WebView2 window to suppress.
        struct Detached;
        impl NewWindowRequest for Detached {
            fn set_handled(&mut self) {}
            fn complete_deferral(&mut self) {}
        }
        let opener = self
            .webview
            .app_handle()
            .try_state::<NewTabOpener>()
            .map(|state| state.inner().clone())
            .ok_or_else(|| "unsupported".to_string())?;
        route_com_new_window(
            self.webview.label(),
            url,
            false,
            &mut Detached,
            &|source, target| opener.open(source, target),
        )
    }

    fn permission(&self, _kind: PermissionKind) -> Result<String, String> {
        // Denial handlers are installed at webview creation in S11.5.
        Ok("deny".to_string())
    }

    fn subscribe_events(&self) -> Result<(), String> {
        ensure_com_handlers(&self.webview)
    }

    fn clear_profile_data(
        &self,
        profile: DataProfile,
        kinds: BTreeSet<DataKind>,
    ) -> Result<(), String> {
        use std::sync::mpsc;
        use webview2_com::ClearBrowsingDataCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS,
        };
        use windows_core::Interface;
        // The shared preview profile is the only one; clearing affects every preview tab.
        let DataProfile::SharedPreview = profile;
        let mask = browsing_data_kinds_mask(&kinds);
        if mask == 0 {
            return Ok(());
        }
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        self.webview
            .with_webview(move |platform| {
                let completion = tx.clone();
                // SAFETY: called on WebView2's owning UI thread inside with_webview.
                let started = unsafe {
                    (|| -> Option<()> {
                        let core = platform.controller().CoreWebView2().ok()?;
                        let profile = core
                            .cast::<ICoreWebView2_13>()
                            .ok()?
                            .Profile()
                            .ok()?
                            .cast::<ICoreWebView2Profile2>()
                            .ok()?;
                        let handler =
                            ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                                let _ = completion
                                    .send(result.map_err(|_| "operation_failed".to_string()));
                                Ok(())
                            }));
                        profile
                            .ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS(mask), &handler)
                            .ok()
                    })()
                };
                if started.is_none() {
                    // Runtimes without ICoreWebView2Profile2 fail soft.
                    let _ = tx.send(Err("unsupported".to_string()));
                }
            })
            .map_err(|_| "operation_failed".to_string())?;
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| "operation_failed".to_string())?
    }
}

#[cfg(windows)]
const _: () = {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE, COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES,
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
    };
    assert!(COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0 == BROWSING_DATA_KINDS_CACHE_STORAGE);
    assert!(COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES.0 == BROWSING_DATA_KINDS_COOKIES);
    assert!(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0 == BROWSING_DATA_KINDS_DISK_CACHE);
};

#[cfg(windows)]
static COM_HANDLER_LABELS: std::sync::OnceLock<Mutex<std::collections::HashSet<String>>> =
    std::sync::OnceLock::new();

#[cfg(windows)]
fn com_handler_labels() -> std::sync::MutexGuard<'static, std::collections::HashSet<String>> {
    COM_HANDLER_LABELS
        .get_or_init(|| Mutex::new(std::collections::HashSet::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Installs live COM event handlers on a newly created preview tab webview.
/// Handlers only reduce events to plain data and hand them to the sink or the
/// injected opener; registration itself runs asynchronously on the UI thread.
#[cfg(windows)]
pub fn install_com_handlers(webview: &tauri::Webview) -> Result<(), String> {
    use tauri::Manager;
    let label = webview.label().to_string();
    if !is_preview_tab_label(&label) {
        return Err("forbidden_target".to_string());
    }
    com_handler_labels().insert(label.clone());
    let app = webview.app_handle().clone();
    webview
        .with_webview(move |platform| {
            // SAFETY: called on WebView2's owning UI thread inside with_webview.
            if let Ok(core) = unsafe { platform.controller().CoreWebView2() } {
                register_com_handlers(&core, &label, &app);
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

/// Installs handlers only if this label has none yet (a re-created tab gets
/// fresh handlers from `install_com_handlers` in `open_tab`).
#[cfg(windows)]
fn ensure_com_handlers(webview: &tauri::Webview) -> Result<(), String> {
    if com_handler_labels().contains(webview.label()) {
        return Ok(());
    }
    install_com_handlers(webview)
}

#[cfg(windows)]
#[derive(Clone)]
struct ComEventTarget {
    app: tauri::AppHandle,
    mapper: Arc<ComEventMapper>,
}

#[cfg(windows)]
impl ComEventTarget {
    fn emit(&self, event: RawComEvent, can_go: impl FnOnce() -> (bool, bool)) {
        use tauri::Manager;
        if let Some(state) = self.app.try_state::<TabEventState>() {
            let _ = self.mapper.handle(state.inner(), event, can_go);
        }
    }
}

#[cfg(windows)]
fn no_history() -> (bool, bool) {
    (false, false)
}

#[cfg(windows)]
struct ComNewWindowRequest {
    args: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NewWindowRequestedEventArgs,
    deferral: Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral>,
}

#[cfg(windows)]
impl NewWindowRequest for ComNewWindowRequest {
    fn set_handled(&mut self) {
        // SAFETY: invoked synchronously inside the COM handler on the UI thread.
        let _ = unsafe { self.args.SetHandled(true) };
    }

    fn complete_deferral(&mut self) {
        if let Some(deferral) = self.deferral.take() {
            // SAFETY: invoked synchronously inside the COM handler on the UI thread.
            let _ = unsafe { deferral.Complete() };
        }
    }
}

/// The document-created relay script this tab registered for its latest
/// navigation. `seq` lets a late add-completion detect it was superseded.
#[cfg(windows)]
#[derive(Default)]
struct RelayScriptSlot {
    seq: u64,
    id: Option<String>,
}

/// Swaps the tab's relay script for one carrying the navigation's fresh token,
/// so the next document never receives the previous one. The creation script
/// Tauri injected stays, but its token is dead after the first commit.
#[cfg(windows)]
fn replace_relay_script(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    slot: &Arc<Mutex<RelayScriptSlot>>,
    token: &str,
) {
    use webview2_com::{AddScriptToExecuteOnDocumentCreatedCompletedHandler, CoTaskMemPWSTR};

    let seq = {
        let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
        guard.seq += 1;
        if let Some(previous) = guard.id.take() {
            let previous_w = CoTaskMemPWSTR::from(previous.as_str());
            // SAFETY: UI thread; the id came from this core's add completion.
            let _ = unsafe {
                core.RemoveScriptToExecuteOnDocumentCreated(*previous_w.as_ref().as_pcwstr())
            };
        }
        guard.seq
    };
    let script_w = CoTaskMemPWSTR::from(crate::preview_events::key_relay_script(token).as_str());
    let completed_slot = slot.clone();
    let completed_core = core.clone();
    let handler =
        AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(move |result, id| {
            if result.is_err() {
                return Ok(());
            }
            let mut guard = completed_slot.lock().unwrap_or_else(|e| e.into_inner());
            if guard.seq == seq {
                guard.id = Some(id);
            } else {
                let stale_w = CoTaskMemPWSTR::from(id.as_str());
                // SAFETY: UI thread completion; a newer navigation superseded this script.
                let _ = unsafe {
                    completed_core
                        .RemoveScriptToExecuteOnDocumentCreated(*stale_w.as_ref().as_pcwstr())
                };
            }
            Ok(())
        }));
    // SAFETY: UI thread; the handler is kept alive by COM until it completes.
    let _ = unsafe {
        core.AddScriptToExecuteOnDocumentCreated(*script_w.as_ref().as_pcwstr(), &handler)
    };
}

/// Each registration fails soft on its own so an older runtime still gets
/// every event it supports.
#[cfg(windows)]
fn register_com_handlers(
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    label: &str,
    app: &tauri::AppHandle,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_15, COREWEBVIEW2_WEB_ERROR_STATUS,
    };
    use webview2_com::{
        take_pwstr, CoTaskMemPWSTR, ContentLoadingEventHandler, DocumentTitleChangedEventHandler,
        FaviconChangedEventHandler, HistoryChangedEventHandler, NavigationCompletedEventHandler,
        NavigationStartingEventHandler, NewWindowRequestedEventHandler, SourceChangedEventHandler,
    };
    use windows_core::Interface;

    let target = ComEventTarget {
        app: app.clone(),
        mapper: Arc::new(ComEventMapper::new(label)),
    };
    let mut token = 0i64;

    let t = target.clone();
    let relay_label = label.to_string();
    let relay_script = Arc::new(Mutex::new(RelayScriptSlot::default()));
    let handler = NavigationStartingEventHandler::create(Box::new(move |sender, args| {
        t.emit(RawComEvent::NavigationStarting, no_history);
        let mut navigation_id = 0u64;
        // SAFETY: args are valid for the duration of this callback.
        let has_id = args
            .as_ref()
            .is_some_and(|args| unsafe { args.NavigationId(&mut navigation_id) }.is_ok());
        if let (true, Some(sender)) = (has_id, sender) {
            if let Some(fresh) =
                crate::preview_events::begin_relay_navigation(&relay_label, navigation_id)
            {
                replace_relay_script(&sender, &relay_script, &fresh);
            }
        }
        Ok(())
    }));
    // SAFETY: UI thread; handler outlives registration via COM refcounting.
    let _ = unsafe { core.add_NavigationStarting(&handler, &mut token) };

    let relay_label = label.to_string();
    let handler = ContentLoadingEventHandler::create(Box::new(move |_sender, args| {
        let mut navigation_id = 0u64;
        // SAFETY: args are valid for the duration of this callback.
        if args
            .as_ref()
            .is_some_and(|args| unsafe { args.NavigationId(&mut navigation_id) }.is_ok())
        {
            crate::preview_events::commit_relay_navigation(&relay_label, navigation_id);
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_ContentLoading(&handler, &mut token) };

    let t = target.clone();
    let handler = NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
        if let Some(args) = args {
            let mut success = RawBool(0);
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            // SAFETY: args are valid for the duration of this callback.
            let is_success = unsafe {
                args.IsSuccess(&mut success as *mut RawBool as *mut _)
                    .is_ok()
                    && success.0 != 0
            };
            // SAFETY: as above.
            let _ = unsafe { args.WebErrorStatus(&mut status) };
            t.emit(
                RawComEvent::NavigationCompleted {
                    is_success,
                    web_error_status: status.0,
                },
                no_history,
            );
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_NavigationCompleted(&handler, &mut token) };

    let t = target.clone();
    let handler = SourceChangedEventHandler::create(Box::new(move |sender, _args| {
        if let Some(sender) = sender {
            let mut raw = CoTaskMemPWSTR::from("").take();
            // SAFETY: sender is the live core webview raising this event.
            if unsafe { sender.Source(&mut raw) }.is_ok() {
                t.emit(
                    RawComEvent::SourceChanged {
                        url: take_pwstr(raw),
                    },
                    no_history,
                );
            }
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_SourceChanged(&handler, &mut token) };

    let t = target.clone();
    let handler = HistoryChangedEventHandler::create(Box::new(move |sender, _args| {
        if let Some(sender) = sender {
            let mut back = RawBool(0);
            let mut forward = RawBool(0);
            // SAFETY: sender is the live core webview raising this event.
            let read = unsafe {
                sender
                    .CanGoBack(&mut back as *mut RawBool as *mut _)
                    .is_ok()
                    && sender
                        .CanGoForward(&mut forward as *mut RawBool as *mut _)
                        .is_ok()
            };
            if read {
                t.emit(RawComEvent::HistoryChanged, || {
                    (back.0 != 0, forward.0 != 0)
                });
            }
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_HistoryChanged(&handler, &mut token) };

    let t = target.clone();
    let handler = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _args| {
        if let Some(sender) = sender {
            let mut raw = CoTaskMemPWSTR::from("").take();
            // SAFETY: sender is the live core webview raising this event.
            if unsafe { sender.DocumentTitle(&mut raw) }.is_ok() {
                t.emit(
                    RawComEvent::DocumentTitleChanged {
                        title: take_pwstr(raw),
                    },
                    no_history,
                );
            }
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_DocumentTitleChanged(&handler, &mut token) };

    // ICoreWebView2_15 is absent on older runtimes; favicon events then stay off.
    if let Ok(core15) = core.cast::<ICoreWebView2_15>() {
        let t = target.clone();
        let handler = FaviconChangedEventHandler::create(Box::new(move |sender, _args| {
            let favicon_url = sender.and_then(|sender| {
                let sender15 = sender.cast::<ICoreWebView2_15>().ok()?;
                let mut raw = CoTaskMemPWSTR::from("").take();
                // SAFETY: sender is the live core webview raising this event.
                unsafe { sender15.FaviconUri(&mut raw) }.ok()?;
                Some(take_pwstr(raw)).filter(|url| !url.is_empty())
            });
            t.emit(RawComEvent::FaviconChanged { favicon_url }, no_history);
            Ok(())
        }));
        // SAFETY: UI thread registration.
        let _ = unsafe { core15.add_FaviconChanged(&handler, &mut token) };
    }

    let source_label = label.to_string();
    let opener_app = app.clone();
    let handler = NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
        use tauri::Manager;
        if let Some(args) = args {
            let mut raw = CoTaskMemPWSTR::from("").take();
            // SAFETY: args are valid for the duration of this callback.
            let uri = if unsafe { args.Uri(&mut raw) }.is_ok() {
                take_pwstr(raw)
            } else {
                String::new()
            };
            // SAFETY: as above.
            let deferral = unsafe { args.GetDeferral() }.ok();
            let mut request = ComNewWindowRequest { args, deferral };
            let open =
                |opener: Option<&str>, url: &str| match opener_app.try_state::<NewTabOpener>() {
                    Some(state) => state.open(opener, url),
                    None => Err("unsupported".to_string()),
                };
            if route_com_new_window(&source_label, &uri, false, &mut request, &open).is_err()
                && crate::preview::is_allowed_preview_url(&uri)
            {
                if let Some(core_sender) = sender {
                    let uri_w = CoTaskMemPWSTR::from(uri.as_str());
                    // SAFETY: sender is the live core webview raising this event on the UI thread.
                    let _ = unsafe { core_sender.Navigate(*uri_w.as_ref().as_pcwstr()) };
                }
            }
        }
        Ok(())
    }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_NewWindowRequested(&handler, &mut token) };

    let relay_label = label.to_string();
    let relay_app = app.clone();
    let handler =
        webview2_com::WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
            use tauri::Manager;
            if let Some(args) = args {
                let mut raw = CoTaskMemPWSTR::from("").take();
                // SAFETY: args are valid for the duration of this callback.
                if unsafe { args.WebMessageAsJson(&mut raw) }.is_ok() {
                    let message = take_pwstr(raw);
                    if let Some(state) = relay_app.try_state::<TabEventState>() {
                        let _ =
                            crate::preview_events::relay_key(state.inner(), &relay_label, &message);
                    }
                }
            }
            Ok(())
        }));
    // SAFETY: UI thread registration.
    let _ = unsafe { core.add_WebMessageReceived(&handler, &mut token) };

    let pf_label = label.to_string();
    let pf_app = app.clone();
    let pf_handler =
        webview2_com::ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
            use tauri::Manager;
            let failure_kind = args
                .and_then(|a| {
                    let mut kind = Default::default();
                    // SAFETY: args are valid for the duration of this callback.
                    unsafe { a.ProcessFailedKind(&mut kind) }.ok().map(|_| kind.0)
                })
                .unwrap_or(-1);
            if let Some(state) = pf_app.try_state::<TabEventState>() {
                let _ = crate::preview_events::emit_tab_event(
                    state.inner(),
                    &pf_label,
                    PreviewEventKind::ProcessFailed,
                    TabEventFields {
                        failure_kind: Some(failure_kind),
                        ..Default::default()
                    },
                );
            }
            Ok(())
        }));
    // The token is deliberately not kept: like every handler above, this one lives exactly as long
    // as the tab's CoreWebView2 and goes away with it on `close()`, so nothing ever removes it.
    // A failed registration does matter, though: crash recovery would silently never fire.
    let mut pf_token = 0i64;
    // SAFETY: UI thread registration.
    if let Err(err) = unsafe { core.add_ProcessFailed(&pf_handler, &mut pf_token) } {
        eprintln!("usagii: ProcessFailed handler registration failed for {label}: {err}");
    }
}

/// Upper bound for one `TrySuspend` / `Resume` round-trip on the UI thread.
#[cfg(windows)]
const SUSPEND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// Suspends or resumes a preview tab WebView2 instance using `ICoreWebView2_3::TrySuspend` /
/// `Resume` and mutes/unmutes audio via `ICoreWebView2_8::SetIsMuted`.
///
/// WebView2 requires the WebView to be hidden *before* calling `TrySuspend`, and `is_successful`
/// must be checked before muting. Muting happens on the same UI-thread path as the
/// suspend/resume, so its errors propagate while the caller still waits; a suspend that
/// completes after the timeout leaves the mute state alone. Callers should serialize calls per
/// tab with an async mutex.
pub async fn set_tab_suspended_async(webview: tauri::Webview, suspended: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::sync::{Arc, Mutex};
        use tokio::sync::oneshot;
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_3, ICoreWebView2_8};
        use webview2_com::TrySuspendCompletedHandler;
        use windows_core::Interface;

        if suspended {
            let _ = webview.hide();
        }

        let (tx, rx) = oneshot::channel::<Result<(), String>>();
        let tx_cell = Arc::new(Mutex::new(Some(tx)));
        let tx_start = Arc::clone(&tx_cell);

        webview
            .with_webview(move |platform| {
                // SAFETY: UI STA thread inside `with_webview`.
                let run = || -> Result<(), String> {
                    unsafe {
                    let core = platform
                        .controller()
                        .CoreWebView2()
                        .map_err(|_| "operation_failed".to_string())?;
                    let core3 = core
                        .cast::<ICoreWebView2_3>()
                        .map_err(|_| "unsupported".to_string())?;
                    let core8 = core
                        .cast::<ICoreWebView2_8>()
                        .map_err(|_| "unsupported".to_string())?;
                    if suspended {
                        let tx_cb = Arc::clone(&tx_start);
                        let handler =
                            TrySuspendCompletedHandler::create(Box::new(move |hr, is_successful| {
                                let sender = tx_cb.lock().ok().and_then(|mut guard| guard.take());
                                // Mute only while the caller still waits. After a timeout the
                                // per-tab lock is released and a later Resume may already have
                                // unmuted the tab; muting now would undo the newer intent. A
                                // suspended renderer plays no audio, so skipping is harmless.
                                let Some(sender) = sender.filter(|s| !s.is_closed()) else {
                                    return Ok(());
                                };
                                let res = hr.map_err(|_| "operation_failed".to_string()).and_then(
                                    |_| {
                                        if !is_successful {
                                            return Err("operation_failed".to_string());
                                        }
                                        // Completion handlers run on the UI STA thread.
                                        core8
                                            .SetIsMuted(true)
                                            .map_err(|_| "mute_failed".to_string())
                                    },
                                );
                                let _ = sender.send(res);
                                Ok(())
                            }));
                        core3
                            .TrySuspend(&handler)
                            .map_err(|_| "operation_failed".to_string())
                    } else {
                        core3.Resume().map_err(|_| "operation_failed".to_string())?;
                        core8
                            .SetIsMuted(false)
                            .map_err(|_| "unmute_failed".to_string())?;
                        if let Ok(mut guard) = tx_start.lock() {
                            if let Some(sender) = guard.take() {
                                let _ = sender.send(Ok(()));
                            }
                        }
                        Ok(())
                    }
                    }
                };
                let start_res = run();

                if let Err(err) = start_res {
                    if let Ok(mut guard) = tx_start.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(Err(err));
                        }
                    }
                }
            })
            .map_err(|_| "operation_failed".to_string())?;

        // TrySuspend can take a while on a busy renderer. On timeout the receiver drops, and a late
        // completion then skips its mute (see the handler), so it cannot override a newer Resume.
        tokio::time::timeout(SUSPEND_TIMEOUT, rx)
            .await
            .map_err(|_| "suspend_timed_out".to_string())?
            .map_err(|_| "operation_failed".to_string())?
    }

    #[cfg(not(windows))]
    {
        let _ = (webview, suspended);
        Ok(())
    }
}

// ---- S11.15 overflow-tool core -------------------------------------------

/// DevTools opens only for a valid preview tab and only on explicit user action.
/// `open` is the Tauri wrapper; never called for `main` or non-preview labels.
pub fn open_devtools(
    label: &str,
    user_initiated: bool,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    if !user_initiated {
        return Err("user_action_required".to_string());
    }
    open(label)
}

pub fn set_zoom(port: &dyn PreviewComPort, label: &str, factor: f64) -> Result<(), String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    let clamped = factor.clamp(0.5, 2.0);
    port.set_zoom(clamped).map_err(|code| normalize_code(&code))
}

pub fn clear_data(port: &dyn PreviewComPort, label: &str) -> Result<(), String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    let kinds = BTreeSet::from([DataKind::Cache, DataKind::Cookies]);
    port.clear_profile_data(DataProfile::SharedPreview, kinds)
        .map_err(|code| normalize_code(&code))
}

pub fn probe_runtime_features(
    port: &dyn PreviewComPort,
    label: &str,
) -> Result<PreviewFeatureSupport, String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    Ok(port.runtime_features())
}

pub fn get_favicon(port: &dyn PreviewComPort, label: &str) -> Result<String, String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    if port.runtime_features().favicon == FeatureAvailability::Unsupported {
        return Err("favicon_unsupported".to_string());
    }
    port.favicon().map_err(|code| {
        if normalize_code(&code) == "unsupported" {
            "favicon_unsupported".to_string()
        } else {
            normalize_code(&code)
        }
    })
}

pub fn find_in_page(port: &dyn PreviewComPort, label: &str, text: &str) -> Result<String, String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    if port.runtime_features().find == FeatureAvailability::Unsupported {
        return Err("find_unsupported".to_string());
    }
    port.find(text).map_err(|code| {
        if normalize_code(&code) == "unsupported" {
            "find_unsupported".to_string()
        } else {
            normalize_code(&code)
        }
    })
}

pub fn set_color_scheme(
    port: &dyn PreviewComPort,
    label: &str,
    scheme: &str,
) -> Result<(), String> {
    if !is_preview_tab_label(label) {
        return Err("forbidden_target".to_string());
    }
    let mapped = match scheme {
        "light" => "light",
        "dark" => "dark",
        "system" => "auto",
        _ => return Err("invalid_color_scheme".to_string()),
    };
    if port.runtime_features().theme == FeatureAvailability::Unsupported {
        return Err("theme_unsupported".to_string());
    }
    port.set_theme(mapped).map_err(|code| {
        if normalize_code(&code) == "unsupported" {
            "theme_unsupported".to_string()
        } else {
            normalize_code(&code)
        }
    })
}

pub fn open_external(
    url: &str,
    shell_open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    let parsed = tauri::Url::parse(url).map_err(|_| "invalid_url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("invalid_url".to_string());
    }
    // Hand the shell the parser's serialization, never the raw input: it has stray whitespace and
    // control characters stripped and `"` / spaces percent-encoded, so nothing in the URL can
    // split or re-quote the opener's command line.
    shell_open(parsed.as_str())
}

/// Tracks the active tab's broker target and attach nonce across switches so
/// annotation / CDP calls always route to the active preview tab.
pub struct ActiveTabBrokerBinding {
    active_target: Option<String>,
    attach_nonce: String,
}

impl ActiveTabBrokerBinding {
    pub fn new(initial_nonce: String) -> Self {
        Self {
            active_target: None,
            attach_nonce: initial_nonce,
        }
    }

    pub fn active_target(&self) -> Option<&str> {
        self.active_target.as_deref()
    }

    pub fn attach_nonce(&self) -> &str {
        &self.attach_nonce
    }

    pub fn rebind(
        &mut self,
        registry: &TabRegistry,
        tab_id: &str,
        fresh_nonce: String,
    ) -> Result<(&str, &str), String> {
        validate_active_navigation_target(registry, tab_id)?;
        self.active_target = Some(tab_id.to_string());
        self.attach_nonce = fresh_nonce;
        Ok((
            self.active_target.as_deref().unwrap_or(""),
            &self.attach_nonce,
        ))
    }

    pub fn route_broker_call<'a, V: PeerVerifier + 'a, B: CdpTransportBackend + 'a>(
        &self,
        registry: &TabRegistry,
        broker_for_target: impl FnOnce(&str) -> Option<&'a PreviewCdpBroker<V, B>>,
        peer: &BrokerPeer,
        session_handle: &str,
        method: &str,
        params_json: &str,
    ) -> Result<String, String> {
        let bound_target = self
            .active_target
            .as_deref()
            .ok_or_else(|| "unknown_target".to_string())?;
        validate_active_navigation_target(registry, bound_target)?;
        let broker = broker_for_target(bound_target).ok_or_else(|| "unknown_target".to_string())?;
        broker
            .call_cdp(peer, bound_target, session_handle, method, params_json)
            .map_err(|err| err.code.as_str().to_string())
    }
}

fn normalize_code(raw: &str) -> String {
    match raw {
        "unsupported"
        | "find_unsupported"
        | "favicon_unsupported"
        | "theme_unsupported"
        | "operation_failed"
        | "forbidden_target"
        | "unknown_target"
        | "invalid_color_scheme"
        | "user_action_required" => raw.to_string(),
        _ => "operation_failed".to_string(),
    }
}

// ---- S11.16 new-window routing, permissions and blocklist -----------------

/// Routes a `NewWindowRequested` to a new child preview tab. The port is the
/// only window-creation boundary; no OS/top-level window is ever created.
pub fn handle_new_window_requested(
    port: &dyn PreviewComPort,
    tabs: &mut TabRegistry,
    source_label: &str,
    url: &str,
    noopener: bool,
    complete_deferral: &mut dyn FnMut(&TabRegistry, &str),
) -> Result<String, String> {
    validate_preview_navigation(source_label, url)?;
    if tabs.get(source_label).is_none() {
        return Err("unknown_target".to_string());
    }
    if tabs.len() >= tabs.capacity_hint() {
        return Err("too_many_tabs".to_string());
    }
    let opener = if noopener { None } else { Some(source_label) };
    let child = port
        .create_child(opener)
        .map_err(|code| normalize_code(&code))?;
    tabs.insert_child(child.clone(), url)?;
    complete_deferral(tabs, &child);
    Ok(child)
}

/// Every preview tab denies camera, microphone, geolocation and unknown kinds.
pub fn preview_permission_decision(kind: PermissionKind) -> tauri::webview::PermissionResponse {
    let _ = kind;
    tauri::webview::PermissionResponse::Deny
}

/// Applies the URL blocklist to every tab label; never allows non-http(s).
pub fn validate_preview_navigation(tab_label: &str, url: &str) -> Result<(), String> {
    if !is_preview_tab_label(tab_label) {
        return Err("forbidden_target".to_string());
    }
    if !crate::preview::is_allowed_preview_url(url) {
        return Err("forbidden_target".to_string());
    }
    Ok(())
}
