//! Cross-platform accessibility-first UI automation layer.
//!
//! Windows implements native `IUIAutomation` COM tree traversal and element invocation
//! with normalized `[0.0, 1.0]` bounding coordinates. macOS and Linux expose matching
//! trait stubs for future `AXUIElement` and `AT-SPI` backends.

use serde::{Deserialize, Serialize};

#[cfg(target_os = "windows")]
pub mod windows;

#[cfg(target_os = "macos")]
pub mod macos;

#[cfg(target_os = "linux")]
pub mod linux;

pub const MAX_UIA_DEPTH: usize = 25;
pub const MAX_UIA_NODES: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaNormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaNode {
    pub ref_id: String,
    pub name: String,
    pub control_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub depth: usize,
    pub interactive: bool,
    pub bounds: UiaNormalizedRect,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaSnapshot {
    pub generation: u64,
    pub window_title: String,
    pub window_id: String,
    pub truncated: bool,
    pub nodes: Vec<UiaNode>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UiaActionKind {
    Invoke,
    SetValue,
    Focus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaActionRequest {
    /// Required: the native side refuses (`stale_ref`) any ref whose snapshot generation is not active.
    pub generation: u64,
    pub ref_id: String,
    pub action: UiaActionKind,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaActionResult {
    pub ok: bool,
    pub route: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// Normalizes an element's pixel rectangle `(left, top, right, bottom)` relative to
/// a container `(origin_x, origin_y, container_w, container_h)` into clamped `[0.0, 1.0]`
/// coordinates. Zero or negative container dimensions return a zeroed rectangle.
pub fn normalize_rect(
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    origin_x: f64,
    origin_y: f64,
    container_w: f64,
    container_h: f64,
) -> UiaNormalizedRect {
    if !container_w.is_finite()
        || !container_h.is_finite()
        || container_w <= 0.0
        || container_h <= 0.0
    {
        return UiaNormalizedRect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
    }

    let x1 = ((left - origin_x) / container_w).clamp(0.0, 1.0);
    let y1 = ((top - origin_y) / container_h).clamp(0.0, 1.0);
    let x2 = ((right - origin_x) / container_w).clamp(0.0, 1.0);
    let y2 = ((bottom - origin_y) / container_h).clamp(0.0, 1.0);

    UiaNormalizedRect {
        x: x1,
        y: y1,
        width: (x2 - x1).max(0.0),
        height: (y2 - y1).max(0.0),
    }
}

pub trait AccessibilityPlatform: Send + Sync {
    fn snapshot(&self, window_id: Option<&str>) -> Result<UiaSnapshot, String>;
    fn invoke(&self, request: &UiaActionRequest) -> Result<UiaActionResult, String>;
}

pub fn default_platform() -> &'static dyn AccessibilityPlatform {
    #[cfg(target_os = "windows")]
    {
        windows::WindowsUiaPlatform::global()
    }
    #[cfg(target_os = "macos")]
    {
        &macos::MacosAccessibilityStub
    }
    #[cfg(target_os = "linux")]
    {
        &linux::LinuxAccessibilityStub
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        struct UnsupportedPlatform;
        impl AccessibilityPlatform for UnsupportedPlatform {
            fn snapshot(&self, _window_id: Option<&str>) -> Result<UiaSnapshot, String> {
                Err("accessibility_platform_unsupported_on_os".to_string())
            }
            fn invoke(&self, _request: &UiaActionRequest) -> Result<UiaActionResult, String> {
                Err("accessibility_platform_unsupported_on_os".to_string())
            }
        }
        static UNSUPPORTED: UnsupportedPlatform = UnsupportedPlatform;
        &UNSUPPORTED
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rect_maps_inside_bounds_and_clamps_overflow() {
        let rect = normalize_rect(250.0, 150.0, 1200.0, 700.0, 100.0, 100.0, 1000.0, 500.0);
        assert!((rect.x - 0.15).abs() < 1e-9);
        assert!((rect.y - 0.10).abs() < 1e-9);
        assert!((rect.width - 0.85).abs() < 1e-9);
        assert!((rect.height - 0.90).abs() < 1e-9);
    }

    #[test]
    fn normalize_rect_handles_negative_multi_monitor_origin_and_zero_size() {
        let multi = normalize_rect(-1820.0, 50.0, -1620.0, 150.0, -1920.0, 0.0, 1920.0, 1080.0);
        assert!((multi.x - (100.0 / 1920.0)).abs() < 1e-9);
        assert!((multi.width - (200.0 / 1920.0)).abs() < 1e-9);

        let zero = normalize_rect(10.0, 10.0, 50.0, 50.0, 0.0, 0.0, 0.0, 100.0);
        assert_eq!(zero, UiaNormalizedRect { x: 0.0, y: 0.0, width: 0.0, height: 0.0 });
    }

    #[test]
    fn action_request_requires_generation() {
        let without = serde_json::from_str::<UiaActionRequest>(r#"{"refId":"uia-1","action":"invoke"}"#);
        assert!(without.is_err(), "a request without generation must be rejected, not skip the stale check");

        let with: UiaActionRequest = serde_json::from_str(
            r#"{"generation":7,"refId":"uia-1","action":"invoke"}"#,
        )
        .expect("explicit generation should deserialize");
        assert_eq!(with.generation, 7);
    }
}
