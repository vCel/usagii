//! Chromium-native WebView2 overlay handoff & background synchronization bridge.
//!
//! When a CSS `backdrop-filter: blur(24px)` overlay (`<GlassPopover />`, `<GlassMenu />`,
//! `<Select />`, `<ModalHost />`) intersects a child WebView2 pane (`<WebView2Surface />`),
//! Chrome's CSS compositor cannot sample pixels directly from a separate native child HWND.
//! Instead of fighting Win32 HWNDs (`CreateForWindow` on `WS_CHILD`, `SetParentWindow` parking
//! windows, `ShowWindow(SW_HIDE)`, or `RGN_DIFF` cutout holes), this bridge keeps one static,
//! full-pane `HWND` and coordinates an atomic Chromium-native swap:
//! 1. **0% Idle Cost:** No capture loops, screencasts, or GPU work run unless an overlay intersects.
//! 2. **Background Sync (`SetDefaultBackgroundColor`):** Locks `ICoreWebView2Controller2` background
//!    color to the active theme's `--ura-bg-canvas` RGB (`alpha = 255`) so uninitialized or resizing
//!    surfaces never flash black or white.
//! 3. **Atomic Swap-In:** Captures the current live frame directly from Chromium via
//!    `ICoreWebView2::CapturePreview` (PNG bytes), paints onto `<canvas>`, waits 1 rAF in UI, then
//!    calls `ICoreWebView2Controller::SetIsVisible(false)` and optionally starts CDP
//!    `Page.startScreencast` (`0.25x` logical for dimmed modals, `1x` logical for un-dimmed popovers).
//! 4. **Atomic Swap-Out:** Calls `SetIsVisible(true)` and `Page.stopScreencast` first, then waits
//!    1 rAF in UI before clearing `<canvas>`.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Event emitted to `"main"` whenever CDP `Page.screencastFrame` delivers a frame during swap.
pub const SCREENCAST_FRAME_EVENT: &str = "webview2-surface:screencast-frame";

pub const MODAL_SCREENCAST_SCALE: f64 = 0.25;
pub const POPOVER_SCREENCAST_SCALE: f64 = 1.0;
pub const SCREENCAST_JPEG_QUALITY: u8 = 60;
pub const POPOVER_SCREENCAST_JPEG_QUALITY: u8 = 85;
pub const SCREENCAST_EVERY_NTH_FRAME: u32 = 2;

const MIN_SCREENCAST_DIM: u32 = 64;
const MODAL_MAX_DIM: u32 = 2048;
const POPOVER_MAX_DIM: u32 = 2048;
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(3);

/// Overlay kind driving CDP screencast downscale policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CaptureMode {
    Modal,
    Popover,
}

/// Active theme canvas RGB values synced to `ICoreWebView2Controller2::SetDefaultBackgroundColor`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CanvasRgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Default for CanvasRgb {
    fn default() -> Self {
        // Warm Usagi dark canvas (`#11100e`) prevents white flash before CSS theme sync runs.
        Self {
            r: 17,
            g: 16,
            b: 14,
        }
    }
}

/// Payload emitted to `"main"` for each CDP `Page.screencastFrame`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreencastFramePayload {
    pub surface_id: String,
    pub target_label: String,
    pub generation: u64,
    pub mime: &'static str,
    pub data: String,
}

/// Window-local physical-pixel rounded rectangle subtracted from `WRY_WEBVIEW` via `SetWindowRgn`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutoutRectPx {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub radius: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveSurfaceSwap {
    target_label: String,
    generation: u64,
    hidden_native: bool,
    has_cutouts: bool,
    screencast_active: bool,
}

fn has_conflicting_owner(
    entries: &HashMap<String, ActiveSurfaceSwap>,
    surface_id: &str,
    target_label: &str,
) -> bool {
    entries.iter().any(|(id, entry)| {
        // Window regions and CDP screencasts are shared by the HWND, not by the DOM mount.
        (id == surface_id) != (entry.target_label == target_label)
    })
}

#[cfg(windows)]
thread_local! {
    static SCREENCAST_RECEIVERS: std::cell::RefCell<
        HashMap<
            String,
            (
                webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DevToolsProtocolEventReceiver,
                i64,
            ),
        >,
    > = std::cell::RefCell::new(HashMap::new());
}

/// Physical `(x, y, width, height)` of a preview target.
type TargetRect = (i32, i32, i32, i32);

/// Shared Tauri managed state coordinating swapped surfaces, per-overlay cutouts, screencast receivers, and canvas color.
#[derive(Default)]
pub struct WebView2BridgeState {
    default_bg: Mutex<CanvasRgb>,
    swapped_surfaces: Arc<Mutex<HashMap<String, ActiveSurfaceSwap>>>,
    target_bounds: Arc<Mutex<HashMap<String, TargetRect>>>,
    target_corner_radii: Arc<Mutex<HashMap<String, (f64, f64)>>>,
    target_cutouts: Arc<Mutex<HashMap<String, Vec<CutoutRectPx>>>>,
    cleared_cutout_generation: Arc<Mutex<HashMap<String, u64>>>,
    #[cfg(windows)]
    registered_screencast_receivers: Mutex<HashSet<String>>,
}

impl WebView2BridgeState {
    /// Returns the last theme `--ura-bg-canvas` RGB synced from the UI.
    pub fn default_background_rgb(&self) -> (u8, u8, u8) {
        let bg = *self.default_bg.lock().unwrap_or_else(|e| e.into_inner());
        (bg.r, bg.g, bg.b)
    }

    /// Updates stored canvas RGB (used on Windows theme sync and tested cleanly cross-platform).
    pub fn set_stored_background_rgb(&self, r: u8, g: u8, b: u8) {
        let mut bg = self.default_bg.lock().unwrap_or_else(|e| e.into_inner());
        *bg = CanvasRgb { r, g, b };
    }

    /// Records the latest onscreen physical bounds `(x, y, width, height)` for `target_label`.
    /// Ignores parked offscreen coordinates (`<= -16000`) and degenerate sizes.
    pub fn set_target_bounds(&self, target_label: &str, x: i32, y: i32, w: i32, h: i32) {
        if x <= -16_000 || y <= -16_000 || w <= 0 || h <= 0 {
            return;
        }
        let mut guard = self.target_bounds.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(target_label.to_string(), (x, y, w, h));
    }

    /// Returns the last saved onscreen physical bounds `(x, y, width, height)` for `target_label`.
    pub fn saved_target_bounds(&self, target_label: &str) -> Option<(i32, i32, i32, i32)> {
        let guard = self.target_bounds.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(target_label).copied()
    }

    #[cfg(any(windows, test))]
    fn remember_parked_bounds(&self, target_label: &str, bounds: (i32, i32, i32, i32)) {
        let mut guard = self.target_bounds.lock().unwrap_or_else(|e| e.into_inner());
        guard.entry(target_label.to_string()).or_insert(bounds);
    }

    /// Records the bottom-left / bottom-right corner radii (in logical CSS px) for `target_label`.
    pub fn set_target_corner_radii(&self, target_label: &str, radii: (f64, f64)) {
        let mut guard = self
            .target_corner_radii
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.insert(target_label.to_string(), radii);
    }

    /// Returns the stored bottom corner radii (logical CSS px) for `target_label`.
    pub fn target_corner_radii(&self, target_label: &str) -> (f64, f64) {
        let guard = self
            .target_corner_radii
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.get(target_label).copied().unwrap_or((0.0, 0.0))
    }

    /// Returns active window-local physical cutout rects for `target_label`.
    pub fn active_cutouts(&self, target_label: &str) -> Vec<CutoutRectPx> {
        let guard = self
            .target_cutouts
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.get(target_label).cloned().unwrap_or_default()
    }

    /// Replaces the active cutout rects for `target_label` if `generation` is current.
    /// Rejects stale generations so an older close cannot clear a newer session's cutouts.
    pub fn update_cutouts_for_surface(
        &self,
        surface_id: &str,
        target_label: &str,
        generation: u64,
        cutouts: Vec<CutoutRectPx>,
    ) -> bool {
        let non_empty = !cutouts.is_empty();
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut cleared_guard = self
            .cleared_cutout_generation
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if non_empty {
            if cleared_guard
                .get(surface_id)
                .is_some_and(|&cleared| generation <= cleared)
            {
                return false;
            }
            if has_conflicting_owner(&guard, surface_id, target_label) {
                return false;
            }
            let (preserve_hidden, preserve_screencast) =
                if let Some(existing) = guard.get(surface_id) {
                    if generation < existing.generation {
                        return false;
                    }
                    (existing.hidden_native, existing.screencast_active)
                } else {
                    (false, false)
                };
            guard.insert(
                surface_id.to_string(),
                ActiveSurfaceSwap {
                    target_label: target_label.to_string(),
                    generation,
                    hidden_native: preserve_hidden,
                    has_cutouts: true,
                    screencast_active: preserve_screencast,
                },
            );
        } else {
            let remove_entry = {
                let Some(existing) = guard.get_mut(surface_id) else {
                    return false;
                };
                if existing.generation != generation || existing.target_label != target_label {
                    return false;
                }
                existing.has_cutouts = false;
                !existing.hidden_native && !existing.screencast_active
            };
            if remove_entry {
                guard.remove(surface_id);
            }
            cleared_guard
                .entry(surface_id.to_string())
                .and_modify(|g| *g = (*g).max(generation))
                .or_insert(generation);
        }
        drop(cleared_guard);
        let mut cut_guard = self
            .target_cutouts
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if non_empty {
            cut_guard.insert(target_label.to_string(), cutouts);
        } else {
            cut_guard.remove(target_label);
        }
        true
    }

    /// Returns true if any `<WebView2Surface />` currently has `target_label` parked offscreen (`modal` swap).
    pub fn is_target_swapped(&self, target_label: &str) -> bool {
        let guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .values()
            .any(|entry| entry.target_label == target_label && entry.hidden_native)
    }

    #[cfg(windows)]
    fn is_surface_hidden(&self, surface_id: &str, target_label: &str, generation: u64) -> bool {
        self.swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(surface_id)
            .is_some_and(|entry| {
                entry.target_label == target_label
                    && entry.generation == generation
                    && entry.hidden_native
            })
    }

    #[cfg(windows)]
    fn has_active_screencast(&self, target_label: &str, owner: Option<(&str, u64)>) -> bool {
        self.swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|(id, entry)| {
                entry.target_label == target_label
                    && entry.screencast_active
                    && owner.is_none_or(|(surface_id, generation)| {
                        id == surface_id && entry.generation == generation
                    })
            })
    }

    /// Records `surface_id` as hidden/swapped for `generation`. Rejects stale generations.
    pub fn mark_swapped(&self, surface_id: &str, target_label: &str, generation: u64) -> bool {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if has_conflicting_owner(&guard, surface_id, target_label) {
            return false;
        }
        let (preserve_cutouts, preserve_screencast) = if let Some(existing) = guard.get(surface_id)
        {
            if generation < existing.generation {
                return false;
            }
            if existing.generation != generation {
                self.target_cutouts
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(target_label);
            }
            (
                existing.generation == generation && existing.has_cutouts,
                existing.screencast_active,
            )
        } else {
            (false, false)
        };
        guard.insert(
            surface_id.to_string(),
            ActiveSurfaceSwap {
                target_label: target_label.to_string(),
                generation,
                hidden_native: true,
                has_cutouts: preserve_cutouts,
                screencast_active: preserve_screencast,
            },
        );
        true
    }

    /// Marks `surface_id` as actively streaming screencast frames for `generation`. Rejects stale generations.
    pub fn mark_screencast_active(
        &self,
        surface_id: &str,
        target_label: &str,
        generation: u64,
    ) -> bool {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if has_conflicting_owner(&guard, surface_id, target_label) {
            return false;
        }
        let (preserve_hidden, preserve_cutouts) = if let Some(existing) = guard.get(surface_id) {
            if generation < existing.generation {
                return false;
            }
            if existing.generation != generation {
                self.target_cutouts
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(target_label);
            }
            // The HWND remains parked until an operation actually moves it back onscreen.
            (
                existing.hidden_native,
                existing.generation == generation && existing.has_cutouts,
            )
        } else {
            (false, false)
        };
        guard.insert(
            surface_id.to_string(),
            ActiveSurfaceSwap {
                target_label: target_label.to_string(),
                generation,
                hidden_native: preserve_hidden,
                has_cutouts: preserve_cutouts,
                screencast_active: true,
            },
        );
        true
    }

    /// Final step of a native restore that already passed the owner/generation check and moved
    /// the view. Clears `generation`'s hidden flag if it still owns the surface, and always
    /// reports the restore as completed: if ownership changed mid-restore (a newer hide, or
    /// `stop_for_target` dropping the entry) the successor's state is left untouched, and
    /// returning `false` would strand the caller in `restoring` with no owner entry to retry.
    pub fn finish_restore(&self, surface_id: &str, generation: u64) -> bool {
        let _ = self.clear_hidden_if_generation(surface_id, generation);
        true
    }

    /// Clears hidden state if `expected_generation` matches the current swap owner; preserves entry until screencast/cutouts clear.
    pub fn clear_hidden_if_generation(
        &self,
        surface_id: &str,
        expected_generation: u64,
    ) -> Option<(String, bool)> {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (target_label, screencast_active, has_cutouts) = {
            let entry = guard.get_mut(surface_id)?;
            if entry.generation != expected_generation {
                return None;
            }
            entry.hidden_native = false;
            (
                entry.target_label.clone(),
                entry.screencast_active,
                entry.has_cutouts,
            )
        };
        if !screencast_active && !has_cutouts {
            guard.remove(surface_id);
        }
        Some((target_label, screencast_active))
    }

    /// Clears screencast state if `expected_generation` and `target_label` match; returns true if `Page.stopScreencast` is needed.
    pub fn clear_screencast_if_generation(
        &self,
        surface_id: &str,
        target_label: &str,
        expected_generation: u64,
    ) -> bool {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (was_active, remove_entry) = {
            let Some(entry) = guard.get_mut(surface_id) else {
                return false;
            };
            if entry.generation != expected_generation || entry.target_label != target_label {
                return false;
            }
            let was_active = entry.screencast_active;
            entry.screencast_active = false;
            (was_active, !entry.hidden_native && !entry.has_cutouts)
        };
        if remove_entry {
            guard.remove(surface_id);
        }
        was_active
    }

    /// Stops any active swap state and screencast associated with `target_label` (e.g. tab close/hide).
    pub fn stop_for_target(&self, app: &tauri::AppHandle, target_label: &str) {
        let removed_had_screencast = {
            let mut guard = self
                .swapped_surfaces
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let keys: Vec<String> = guard
                .iter()
                .filter_map(|(k, v)| {
                    if v.target_label == target_label {
                        Some(k.clone())
                    } else {
                        None
                    }
                })
                .collect();
            let mut cleared_guard = self
                .cleared_cutout_generation
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let mut screencast = false;
            for key in keys {
                if let Some(entry) = guard.remove(&key) {
                    screencast |= entry.screencast_active;
                    cleared_guard
                        .entry(key)
                        .and_modify(|g| *g = (*g).max(entry.generation))
                        .or_insert(entry.generation);
                }
            }
            screencast
        };
        #[cfg(windows)]
        {
            if let Ok(mut cut_map) = self.target_cutouts.lock() {
                cut_map.remove(target_label);
            }
            if let Some(child) = tauri::Manager::get_webview(app, target_label) {
                if removed_had_screencast {
                    let _ = call_cdp_fire_and_forget(&child, "Page.stopScreencast", "{}");
                    let _ = call_cdp_fire_and_forget(
                        &child,
                        "Emulation.setFocusEmulationEnabled",
                        r#"{"enabled":false}"#,
                    );
                }
                let saved = self.saved_target_bounds(target_label);
                let radii = self.target_corner_radii(target_label);
                let _ = restore_webview_fire_and_forget(&child, saved);
                let _ = apply_window_region_for_webview(app, &child, saved, radii, &[]);
                let label_owned = target_label.to_string();
                let _ = child.with_webview(move |_platform| {
                    SCREENCAST_RECEIVERS.with(|cell| {
                        if let Some((receiver, token)) = cell.borrow_mut().remove(&label_owned) {
                            // SAFETY: called on owning WebView2 UI STA thread.
                            unsafe {
                                let _ = receiver.remove_DevToolsProtocolEventReceived(token);
                            }
                        }
                    });
                });
            }
            if let Ok(mut reg) = self.registered_screencast_receivers.lock() {
                reg.remove(target_label);
            }
            if let Ok(mut bounds_map) = self.target_bounds.lock() {
                bounds_map.remove(target_label);
            }
            if let Ok(mut radii_map) = self.target_corner_radii.lock() {
                radii_map.remove(target_label);
            }
        }
        #[cfg(not(windows))]
        let _ = (app, removed_had_screencast);
    }

    fn drain_swaps(&self) -> HashMap<String, (bool, bool)> {
        let mut guard = self
            .swapped_surfaces
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        self.target_cutouts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.cleared_cutout_generation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        let mut targets = HashMap::new();
        for (_, entry) in guard.drain() {
            let flags = targets.entry(entry.target_label).or_insert((false, false));
            flags.0 |= entry.hidden_native;
            flags.1 |= entry.screencast_active;
        }
        targets
    }

    /// Stops swap sessions at a shell document, tab-switch, or shutdown boundary.
    pub fn stop_all(&self, app: &tauri::AppHandle) {
        let targets = self.drain_swaps();
        #[cfg(windows)]
        {
            for (label, (hidden, screencast)) in targets {
                if let Some(child) = tauri::Manager::get_webview(app, &label) {
                    if screencast {
                        let _ = call_cdp_fire_and_forget(&child, "Page.stopScreencast", "{}");
                        let _ = call_cdp_fire_and_forget(
                            &child,
                            "Emulation.setFocusEmulationEnabled",
                            r#"{"enabled":false}"#,
                        );
                    }
                    let saved = self.saved_target_bounds(&label);
                    let radii = self.target_corner_radii(&label);
                    if hidden {
                        let _ = restore_webview_fire_and_forget(&child, saved);
                    }
                    let _ = apply_window_region_for_webview(app, &child, saved, radii, &[]);
                }
            }
        }
        #[cfg(not(windows))]
        let _ = (app, targets);
    }
}

/// Computes `(maxWidth, maxHeight)` for `Page.startScreencast` from overlay mode and pane size.
///
/// `Modal` overlays use a `0.25x` downscale budget (`max(64, round(dim * 0.25))`, clamped to
/// `64..=2048`) behind full-pane dimmed backdrops. `Popover` overlays use `1.0x` so pixels exposed
/// inside the `SetWindowRgn` cutout during open/close blooms match native WebView2 crisply.
pub fn compute_screencast_dimensions(
    mode: CaptureMode,
    logical_width: f64,
    logical_height: f64,
) -> (u32, u32) {
    let clean_w = if logical_width.is_finite() && logical_width > 1.0 {
        logical_width
    } else {
        1.0
    };
    let clean_h = if logical_height.is_finite() && logical_height > 1.0 {
        logical_height
    } else {
        1.0
    };
    let (scale, max_dim) = match mode {
        CaptureMode::Modal => (MODAL_SCREENCAST_SCALE, MODAL_MAX_DIM),
        CaptureMode::Popover => (POPOVER_SCREENCAST_SCALE, POPOVER_MAX_DIM),
    };
    let dst_w = (clean_w * scale)
        .round()
        .clamp(MIN_SCREENCAST_DIM as f64, max_dim as f64) as u32;
    let dst_h = (clean_h * scale)
        .round()
        .clamp(MIN_SCREENCAST_DIM as f64, max_dim as f64) as u32;
    (dst_w, dst_h)
}

fn require_main_preview_target(webview: &tauri::Webview, target_label: &str) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if !crate::preview_tabs::is_preview_tab_label(target_label) {
        return Err("forbidden_target".to_string());
    }
    Ok(())
}

/// Sets `ICoreWebView2Controller2::SetDefaultBackgroundColor` (`A = 255`, active `--ura-bg-canvas`).
#[cfg(windows)]
pub fn apply_default_background_color(
    webview: &tauri::Webview,
    r: u8,
    g: u8,
    b: u8,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller2, COREWEBVIEW2_COLOR,
    };
    use windows_core::Interface;

    let color = COREWEBVIEW2_COLOR {
        A: 255,
        R: r,
        G: g,
        B: b,
    };
    webview
        .with_webview(move |platform| {
            // SAFETY: called on WebView2's owning UI STA thread inside `with_webview`.
            unsafe {
                if let Ok(controller2) = platform.controller().cast::<ICoreWebView2Controller2>() {
                    let _ = controller2.SetDefaultBackgroundColor(color);
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(windows)]
mod win32_park {
    use std::ffi::c_void;

    pub const PARK_OFFSCREEN_COORD: i32 = -32_000;
    pub const SWP_NOSIZE: u32 = 0x0001;
    pub const SWP_NOZORDER: u32 = 0x0004;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const RGN_OR: i32 = 2;
    pub const RGN_DIFF: i32 = 4;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct WinRect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateRoundRectRgn(
            x1: i32,
            y1: i32,
            x2: i32,
            y2: i32,
            w: i32,
            h: i32,
        ) -> *mut c_void;
        pub fn CreateRectRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> *mut c_void;
        pub fn CombineRgn(dst: *mut c_void, src1: *mut c_void, src2: *mut c_void, mode: i32)
            -> i32;
        pub fn DeleteObject(obj: *mut c_void) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn SetWindowPos(
            hwnd: *mut c_void,
            insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        pub fn GetWindowRect(hwnd: *mut c_void, rect: *mut WinRect) -> i32;
        pub fn GetClientRect(hwnd: *mut c_void, rect: *mut WinRect) -> i32;
        pub fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
        pub fn SetWindowRgn(hwnd: *mut c_void, hrgn: *mut c_void, redraw: i32) -> i32;
        pub fn GetParent(hwnd: *mut c_void) -> *mut c_void;
        pub fn MapWindowPoints(
            from: *mut c_void,
            to: *mut c_void,
            points: *mut WinRect,
            count: u32,
        ) -> i32;
        pub fn EnumChildWindows(
            hwnd_parent: *mut c_void,
            lp_enum_func: unsafe extern "system" fn(*mut c_void, isize) -> i32,
            lparam: isize,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn SetLastError(code: u32);
        fn GetLastError() -> u32;
    }

    /// `MapWindowPoints` that tells failure apart from a legitimate zero offset: it returns `0` in
    /// both cases, so the last-error code is cleared first and checked afterwards.
    unsafe fn map_window_rect(from: *mut c_void, to: *mut c_void, rect: &mut WinRect) -> bool {
        SetLastError(0);
        MapWindowPoints(from, to, rect, 2) != 0 || GetLastError() == 0
    }

    struct SubtreeRegionCtx {
        root_hwnd: *mut c_void,
        main_hwnd: *mut c_void,
        eff_scale: f64,
        corner_radii: (f64, f64),
        cutouts: *const super::CutoutRectPx,
        cutouts_len: usize,
    }

    /// Reads `child_hwnd`'s current parent-client physical bounds `(x, y, w, h)`.
    pub unsafe fn current_child_bounds(child_hwnd: *mut c_void) -> Option<(i32, i32, i32, i32)> {
        if child_hwnd.is_null() {
            return None;
        }
        let mut wr = WinRect::default();
        if GetWindowRect(child_hwnd, &mut wr) == 0 {
            return None;
        }
        let parent = GetParent(child_hwnd);
        if !parent.is_null() {
            MapWindowPoints(std::ptr::null_mut(), parent, &mut wr, 2);
        }
        let w = wr.right - wr.left;
        let h = wr.bottom - wr.top;
        if wr.left > -16_000 && wr.top > -16_000 && w > 0 && h > 0 {
            Some((wr.left, wr.top, w, h))
        } else {
            None
        }
    }

    /// Builds and applies the combined `WRY_WEBVIEW` `HRGN`:
    /// bottom-left / bottom-right panel corner clipping minus any active per-popover rounded cutouts.
    pub unsafe fn apply_combined_region(
        child_hwnd: *mut c_void,
        phys_w: i32,
        phys_h: i32,
        eff_scale: f64,
        corner_radii: (f64, f64),
        cutouts: &[super::CutoutRectPx],
    ) {
        if child_hwnd.is_null() || phys_w <= 1 || phys_h <= 1 {
            return;
        }
        let max_radius = (phys_w.min(phys_h) / 2).max(0);
        let bl_px = ((corner_radii.0.max(0.0) * eff_scale).round() as i32).clamp(0, max_radius);
        let br_px = ((corner_radii.1.max(0.0) * eff_scale).round() as i32).clamp(0, max_radius);

        let valid_cutouts: Vec<&super::CutoutRectPx> = cutouts
            .iter()
            .filter(|c| {
                c.width > 0
                    && c.height > 0
                    && c.x < phys_w
                    && c.y < phys_h
                    && c.x + c.width > 0
                    && c.y + c.height > 0
            })
            .collect();

        if bl_px <= 0 && br_px <= 0 && valid_cutouts.is_empty() {
            SetWindowRgn(child_hwnd, std::ptr::null_mut(), 1);
            return;
        }

        let base_rgn = if bl_px <= 0 && br_px <= 0 {
            CreateRectRgn(0, 0, phys_w, phys_h)
        } else if bl_px == br_px {
            let r = bl_px;
            let round_rgn = CreateRoundRectRgn(0, 0, phys_w + 1, phys_h + 1, r * 2, r * 2);
            if round_rgn.is_null() {
                return;
            }
            let top_strip = CreateRectRgn(0, 0, phys_w + 1, r.min(phys_h));
            if !top_strip.is_null() {
                CombineRgn(round_rgn, round_rgn, top_strip, RGN_OR);
                DeleteObject(top_strip);
            }
            round_rgn
        } else {
            let rect_rgn = CreateRectRgn(0, 0, phys_w + 1, phys_h + 1);
            if rect_rgn.is_null() {
                return;
            }
            for &(r, is_right) in &[(bl_px, false), (br_px, true)] {
                if r <= 0 {
                    continue;
                }
                let round = CreateRoundRectRgn(0, 0, phys_w + 1, phys_h + 1, r * 2, r * 2);
                if round.is_null() {
                    continue;
                }
                let x1 = if is_right { (phys_w - r).max(0) } else { 0 };
                let x2 = if is_right { phys_w + 1 } else { r.min(phys_w) };
                let cut = CreateRectRgn(x1, (phys_h - r).max(0), x2, phys_h + 1);
                if !cut.is_null() {
                    CombineRgn(cut, cut, round, RGN_DIFF);
                    CombineRgn(rect_rgn, rect_rgn, cut, RGN_DIFF);
                    DeleteObject(cut);
                }
                DeleteObject(round);
            }
            rect_rgn
        };

        if base_rgn.is_null() {
            return;
        }

        // Subtract each unclamped popover rounded rect so corners stay accurate even when straddling an edge.
        for cut in valid_cutouts {
            let x1 = cut.x;
            let y1 = cut.y;
            let x2 = cut.x + cut.width;
            let y2 = cut.y + cut.height;
            let r = cut.radius.max(0).min(cut.width / 2).min(cut.height / 2);
            let hole = if r > 0 {
                CreateRoundRectRgn(x1, y1, x2 + 1, y2 + 1, r * 2, r * 2)
            } else {
                CreateRectRgn(x1, y1, x2, y2)
            };
            if !hole.is_null() {
                CombineRgn(base_rgn, base_rgn, hole, RGN_DIFF);
                DeleteObject(hole);
            }
        }

        if SetWindowRgn(child_hwnd, base_rgn, 1) == 0 {
            DeleteObject(base_rgn);
        }
    }

    unsafe extern "system" fn enum_subtree_region_proc(target: *mut c_void, lparam: isize) -> i32 {
        let ctx = &*(lparam as *const SubtreeRegionCtx);
        if target.is_null() || target == ctx.main_hwnd || target == ctx.root_hwnd {
            return 1;
        }
        let mut rc = WinRect::default();
        if GetClientRect(target, &mut rc) == 0 {
            return 1;
        }
        let desc_w = rc.right - rc.left;
        let desc_h = rc.bottom - rc.top;
        if desc_w <= 1 || desc_h <= 1 {
            return 1;
        }
        let raw_cutouts = std::slice::from_raw_parts(ctx.cutouts, ctx.cutouts_len);
        let mut mapped: Vec<super::CutoutRectPx> = Vec::with_capacity(raw_cutouts.len());
        for c in raw_cutouts {
            if c.width <= 0 || c.height <= 0 {
                continue;
            }
            let mut pts = WinRect {
                left: c.x,
                top: c.y,
                right: c.x + c.width,
                bottom: c.y + c.height,
            };
            if !map_window_rect(ctx.root_hwnd, target, &mut pts) {
                // The descendant went away mid-enumeration (or is otherwise unmappable): skip it
                // instead of applying a region built from unmapped root-space coordinates.
                return 1;
            }
            let w = pts.right - pts.left;
            let h = pts.bottom - pts.top;
            if w <= 0 || h <= 0 {
                continue;
            }
            mapped.push(super::CutoutRectPx {
                x: pts.left,
                y: pts.top,
                width: w,
                height: h,
                radius: c.radius,
            });
        }

        apply_combined_region(
            target,
            desc_w,
            desc_h,
            ctx.eff_scale,
            ctx.corner_radii,
            &mapped,
        );
        1
    }

    /// Applies the combined region to `child_hwnd` and every descendant WebView2 child HWND
    /// (`Chrome_WidgetWin_*`, `Intermediate D3D Window`) via `EnumChildWindows` + `MapWindowPoints`.
    /// Never clips `main_hwnd`.
    pub unsafe fn apply_combined_region_subtree(
        main_hwnd: *mut c_void,
        child_hwnd: *mut c_void,
        phys_w: i32,
        phys_h: i32,
        eff_scale: f64,
        corner_radii: (f64, f64),
        cutouts: &[super::CutoutRectPx],
    ) {
        if child_hwnd.is_null() || child_hwnd == main_hwnd {
            return;
        }
        apply_combined_region(child_hwnd, phys_w, phys_h, eff_scale, corner_radii, cutouts);
        let mut ctx = SubtreeRegionCtx {
            root_hwnd: child_hwnd,
            main_hwnd,
            eff_scale,
            corner_radii,
            cutouts: cutouts.as_ptr(),
            cutouts_len: cutouts.len(),
        };
        let _ = EnumChildWindows(
            child_hwnd,
            enum_subtree_region_proc,
            &mut ctx as *mut SubtreeRegionCtx as isize,
        );
    }
}

/// Applies the combined bottom-corner + per-popover cutout `HRGN` onto `webview`'s `WRY_WEBVIEW`
/// HWND and all descendant WebView2 child HWNDs (`EnumChildWindows` + `MapWindowPoints`).
#[cfg(windows)]
pub fn apply_window_region_for_webview(
    app: &tauri::AppHandle,
    webview: &tauri::Webview,
    fallback_bounds: Option<(i32, i32, i32, i32)>,
    corner_radii: (f64, f64),
    cutouts: &[CutoutRectPx],
) -> Result<(), String> {
    use std::ffi::c_void;
    use tauri::Manager;

    let Some(main_window) = app.get_window("main") else {
        return Ok(());
    };
    let scale = main_window.scale_factor().unwrap_or(1.0);
    let main_hwnd_raw = main_window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    if main_hwnd_raw == 0 {
        return Ok(());
    }
    let cutouts_owned = cutouts.to_vec();
    webview
        .with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let mut hwnd = std::mem::zeroed();
                if platform.controller().ParentWindow(&mut hwnd).is_err() {
                    return;
                }
                let target_raw = hwnd.0 as isize;
                if target_raw == 0 || target_raw == main_hwnd_raw {
                    return;
                }
                let child_hwnd = target_raw as *mut c_void;
                let dpi = win32_park::GetDpiForWindow(child_hwnd);
                let eff_scale = if dpi >= 96 { dpi as f64 / 96.0 } else { scale };
                let (mut phys_w, mut phys_h) = {
                    let mut ctrl_bounds = std::mem::zeroed();
                    if platform.controller().Bounds(&mut ctrl_bounds).is_ok() {
                        (
                            ctrl_bounds.right - ctrl_bounds.left,
                            ctrl_bounds.bottom - ctrl_bounds.top,
                        )
                    } else {
                        (0, 0)
                    }
                };
                if phys_w <= 1 || phys_h <= 1 {
                    let mut client = win32_park::WinRect::default();
                    if win32_park::GetClientRect(child_hwnd, &mut client) != 0 {
                        phys_w = client.right - client.left;
                        phys_h = client.bottom - client.top;
                    }
                }
                if phys_w <= 1 || phys_h <= 1 {
                    if let Some((_, _, fw, fh)) = fallback_bounds {
                        phys_w = fw;
                        phys_h = fh;
                    }
                }
                win32_park::apply_combined_region_subtree(
                    main_hwnd_raw as *mut c_void,
                    child_hwnd,
                    phys_w,
                    phys_h,
                    eff_scale,
                    corner_radii,
                    &cutouts_owned,
                );
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

/// Notifies all mounted preview child WebView2 controllers that the parent window moved,
/// keeping native `<select>` popups and dropdown anchors aligned with the window.
pub fn notify_parent_window_moved(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        for (label, webview) in app.webviews() {
            if label == crate::preview::PREVIEW_WINDOW_LABEL
                || crate::preview_tabs::is_preview_tab_label(&label)
            {
                let _ = webview.with_webview(|platform| {
                    // SAFETY: UI STA thread inside `with_webview`.
                    unsafe {
                        let _ = platform.controller().NotifyParentWindowPositionChanged();
                    }
                });
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// Resizes an already-parked offscreen `WRY_WEBVIEW` child HWND without bringing it back onscreen.
#[cfg(windows)]
pub fn resize_parked_webview(
    webview: &tauri::Webview,
    app: &tauri::AppHandle,
) -> Result<(), String> {
    use tauri::Manager;
    use windows::Win32::Foundation::RECT;

    let app = app.clone();
    let label = webview.label().to_string();
    webview
        .with_webview(move |platform| {
            let state = app.state::<WebView2BridgeState>();
            if !state.is_target_swapped(&label) {
                return;
            }
            let Some((_, _, w, h)) = state.saved_target_bounds(&label) else {
                return;
            };
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let controller = platform.controller();
                let _ = controller.SetBounds(RECT {
                    left: 0,
                    top: 0,
                    right: w,
                    bottom: h,
                });
                let mut hwnd = std::mem::zeroed();
                if controller.ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
                    let _ = win32_park::SetWindowPos(
                        hwnd.0,
                        std::ptr::null_mut(),
                        win32_park::PARK_OFFSCREEN_COORD,
                        win32_park::PARK_OFFSCREEN_COORD,
                        w,
                        h,
                        win32_park::SWP_NOZORDER | win32_park::SWP_NOACTIVATE,
                    );
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(windows)]
unsafe fn move_webview_to_bounds(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    hwnd: *mut std::ffi::c_void,
    (x, y, w, h): (i32, i32, i32, i32),
) -> bool {
    if controller
        .SetBounds(windows::Win32::Foundation::RECT {
            left: 0,
            top: 0,
            right: w,
            bottom: h,
        })
        .is_err()
    {
        return false;
    }
    win32_park::SetWindowPos(
        hwnd,
        std::ptr::null_mut(),
        x,
        y,
        w,
        h,
        win32_park::SWP_NOZORDER | win32_park::SWP_NOACTIVATE,
    ) != 0
}

#[cfg(windows)]
fn restore_webview_fire_and_forget(
    webview: &tauri::Webview,
    saved: Option<(i32, i32, i32, i32)>,
) -> Result<(), String> {
    webview
        .with_webview(move |platform| {
            // SAFETY: called on WebView2's owning UI STA thread inside `with_webview`.
            unsafe {
                let controller = platform.controller();
                let _ = controller.SetIsVisible(true);
                if let Some(bounds) = saved {
                    let mut hwnd = std::mem::zeroed();
                    if controller.ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
                        move_webview_to_bounds(&controller, hwnd.0, bounds);
                    }
                }
                let _ = controller.NotifyParentWindowPositionChanged();
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(windows)]
fn call_cdp_batch_fire_and_forget(
    webview: &tauri::Webview,
    calls: Vec<(&'static str, String)>,
    should_run: impl FnOnce() -> bool + Send + 'static,
) -> Result<(), String> {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    webview
        .with_webview(move |platform| {
            if !should_run() {
                return;
            }
            // SAFETY: called on WebView2's owning UI STA thread inside `with_webview`.
            unsafe {
                if let Ok(core) = platform.controller().CoreWebView2() {
                    for (method, params) in calls {
                        let method_w = CoTaskMemPWSTR::from(method);
                        let params_w = CoTaskMemPWSTR::from(params.as_str());
                        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                            |_hr, _json| Ok(()),
                        ));
                        let _ = core.CallDevToolsProtocolMethod(
                            *method_w.as_ref().as_pcwstr(),
                            *params_w.as_ref().as_pcwstr(),
                            &handler,
                        );
                    }
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(windows)]
fn call_cdp_fire_and_forget(
    webview: &tauri::Webview,
    method: &str,
    params_json: &str,
) -> Result<(), String> {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    let method_owned = method.to_string();
    let params_owned = params_json.to_string();
    webview
        .with_webview(move |platform| {
            // SAFETY: called on WebView2's owning UI STA thread inside `with_webview`.
            unsafe {
                if let Ok(core) = platform.controller().CoreWebView2() {
                    let method_w = CoTaskMemPWSTR::from(method_owned.as_str());
                    let params_w = CoTaskMemPWSTR::from(params_owned.as_str());
                    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                        |_hr, _json| Ok(()),
                    ));
                    let _ = core.CallDevToolsProtocolMethod(
                        *method_w.as_ref().as_pcwstr(),
                        *params_w.as_ref().as_pcwstr(),
                        &handler,
                    );
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(windows)]
fn read_all_stream_bytes(stream: &windows::Win32::System::Com::IStream) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::{STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};

    unsafe {
        let mut stat = STATSTG::default();
        stream
            .Stat(&mut stat, STATFLAG_NONAME)
            .map_err(|e| format!("IStream::Stat failed: {e}"))?;
        let total = usize::try_from(stat.cbSize).map_err(|_| "capture too large".to_string())?;
        if total == 0 {
            return Ok(Vec::new());
        }
        stream
            .Seek(0, STREAM_SEEK_SET, None)
            .map_err(|e| format!("IStream::Seek failed: {e}"))?;
        let mut buf = vec![0u8; total];
        let mut offset = 0usize;
        while offset < total {
            let mut read = 0u32;
            let remaining = (total - offset).min(u32::MAX as usize) as u32;
            let hr = stream.Read(
                buf[offset..].as_mut_ptr() as *mut core::ffi::c_void,
                remaining,
                Some(&mut read),
            );
            if hr.is_err() {
                return Err(format!("IStream::Read failed: {hr:?}"));
            }
            if read == 0 {
                break;
            }
            offset += read as usize;
        }
        buf.truncate(offset);
        Ok(buf)
    }
}

#[cfg(windows)]
fn ensure_screencast_receiver_registered(
    state: &WebView2BridgeState,
    app: &tauri::AppHandle,
    child: &tauri::Webview,
    target_label: &str,
) -> Result<(), String> {
    use webview2_com::{
        take_pwstr, CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR,
        DevToolsProtocolEventReceivedEventHandler,
    };

    {
        let mut reg = state
            .registered_screencast_receivers
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if reg.contains(target_label) {
            return Ok(());
        }
        reg.insert(target_label.to_string());
    }

    let app_handle = app.clone();
    let label_owned = target_label.to_string();
    let swapped_map = state.swapped_surfaces.clone();
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();

    let dispatch_res = child.with_webview(move |platform| {
        let res = (|| -> Result<(), String> {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let already_cached =
                    SCREENCAST_RECEIVERS.with(|cell| cell.borrow().contains_key(&label_owned));
                if already_cached {
                    return Ok(());
                }
                let core = platform
                    .controller()
                    .CoreWebView2()
                    .map_err(|e| format!("CoreWebView2 unavailable: {e}"))?;
                let event_w = CoTaskMemPWSTR::from("Page.screencastFrame");
                let receiver = core
                    .GetDevToolsProtocolEventReceiver(*event_w.as_ref().as_pcwstr())
                    .map_err(|e| format!("GetDevToolsProtocolEventReceiver failed: {e}"))?;
                let core_for_ack = core.clone();
                let label_for_handler = label_owned.clone();
                let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                    move |_sender, args| {
                        let Some(args) = args else {
                            return Ok(());
                        };
                        let mut raw_pwstr = CoTaskMemPWSTR::from("").take();
                        if args.ParameterObjectAsJson(&mut raw_pwstr).is_err() {
                            return Ok(());
                        }
                        let payload_json = take_pwstr(raw_pwstr);
                        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&payload_json)
                        else {
                            return Ok(());
                        };

                        if let Some(session_id) = parsed
                            .get("sessionId")
                            .and_then(|v| v.as_i64().or_else(|| v.as_u64().map(|n| n as i64)))
                        {
                            let ack_method = CoTaskMemPWSTR::from("Page.screencastFrameAck");
                            let ack_params = CoTaskMemPWSTR::from(
                                format!(r#"{{"sessionId":{session_id}}}"#).as_str(),
                            );
                            let noop = CallDevToolsProtocolMethodCompletedHandler::create(
                                Box::new(|_hr, _res| Ok(())),
                            );
                            let _ = core_for_ack.CallDevToolsProtocolMethod(
                                *ack_method.as_ref().as_pcwstr(),
                                *ack_params.as_ref().as_pcwstr(),
                                &noop,
                            );
                        }

                        let Some(data) = parsed
                            .get("data")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                        else {
                            return Ok(());
                        };

                        let targets: Vec<(String, u64)> = swapped_map
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .iter()
                            .filter_map(|(sid, entry)| {
                                if entry.target_label == label_for_handler
                                    && entry.screencast_active
                                {
                                    Some((sid.clone(), entry.generation))
                                } else {
                                    None
                                }
                            })
                            .collect();

                        for (surface_id, generation) in targets {
                            let _ = tauri::Emitter::emit_to(
                                &app_handle,
                                "main",
                                SCREENCAST_FRAME_EVENT,
                                ScreencastFramePayload {
                                    surface_id,
                                    target_label: label_for_handler.clone(),
                                    generation,
                                    mime: "image/jpeg",
                                    data: data.to_string(),
                                },
                            );
                        }
                        Ok(())
                    },
                ));
                let mut token = 0i64;
                receiver
                    .add_DevToolsProtocolEventReceived(&handler, &mut token)
                    .map_err(|e| format!("add_DevToolsProtocolEventReceived failed: {e}"))?;
                SCREENCAST_RECEIVERS.with(|cell| {
                    cell.borrow_mut()
                        .insert(label_owned.clone(), (receiver, token));
                });
            }
            Ok(())
        })();
        let _ = tx.send(res);
    });

    if dispatch_res.is_err() {
        if let Ok(mut reg) = state.registered_screencast_receivers.lock() {
            reg.remove(target_label);
        }
        return Err("operation_failed".to_string());
    }

    match rx.recv_timeout(CAPTURE_TIMEOUT) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => {
            if let Ok(mut reg) = state.registered_screencast_receivers.lock() {
                reg.remove(target_label);
            }
            Err(e)
        }
        Err(_) => {
            if let Ok(mut reg) = state.registered_screencast_receivers.lock() {
                reg.remove(target_label);
            }
            Err("screencast receiver registration timed out".to_string())
        }
    }
}

/// Syncs active `--ura-bg-canvas` RGB to child WebView2 `ICoreWebView2Controller2::SetDefaultBackgroundColor`.
#[tauri::command]
pub async fn webview2_bridge_set_background_color(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    r: u8,
    g: u8,
    b: u8,
    target_label: Option<String>,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("unauthorized_window".to_string());
    }
    if let Some(ref label) = target_label {
        if !crate::preview_tabs::is_preview_tab_label(label) {
            return Err("forbidden_target".to_string());
        }
    }
    state.set_stored_background_rgb(r, g, b);

    #[cfg(windows)]
    {
        use tauri::Manager;
        if let Some(label) = target_label {
            if let Some(child) = app.get_webview(&label) {
                let _ = apply_default_background_color(&child, r, g, b);
            }
        } else {
            for (label, child) in app.webviews() {
                if crate::preview_tabs::is_preview_tab_label(&label) {
                    let _ = apply_default_background_color(&child, r, g, b);
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = app;

    Ok(())
}

/// Captures a single live frame directly from Chromium via `ICoreWebView2::CapturePreview` (PNG bytes).
#[tauri::command]
pub async fn webview2_bridge_capture_frame(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
) -> Result<tauri::ipc::Response, String> {
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(windows))]
    {
        let _ = app;
        Err("unsupported".to_string())
    }

    #[cfg(windows)]
    {
        use tauri::Manager;
        use webview2_com::CapturePreviewCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;

        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<Vec<u8>, String>>();

        let dispatch_res = child.with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let core = match platform.controller().CoreWebView2() {
                    Ok(c) => c,
                    Err(e) => {
                        let _ = tx.send(Err(format!("CoreWebView2 unavailable: {e}")));
                        return;
                    }
                };
                let stream = match CreateStreamOnHGlobal(HGLOBAL::default(), true) {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = tx.send(Err(format!("CreateStreamOnHGlobal failed: {e}")));
                        return;
                    }
                };
                let stream_for_cb = stream.clone();
                let mut tx_opt = Some(tx);
                let handler = CapturePreviewCompletedHandler::create(Box::new(move |hr_res| {
                    if let Some(sender) = tx_opt.take() {
                        let out = match hr_res {
                            Ok(()) => read_all_stream_bytes(&stream_for_cb),
                            Err(e) => Err(format!("CapturePreview failed: {e}")),
                        };
                        let _ = sender.send(out);
                    }
                    Ok(())
                }));
                if let Err(err) = core.CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                    &stream,
                    &handler,
                ) {
                    // Completion closure wasn't owned if CapturePreview itself errored before queuing.
                    let _ = err;
                }
            }
        });

        if dispatch_res.is_err() {
            return Err("operation_failed".to_string());
        }

        match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
            Ok(Ok(Ok(png_bytes))) => Ok(tauri::ipc::Response::new(png_bytes)),
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) => Err("capture_cancelled".to_string()),
            Err(_) => Err("capture_timed_out".to_string()),
        }
    }
}

/// Atomically parks/restores `WRY_WEBVIEW` offscreen (`(-32000, -32000)`) while keeping
/// `ICoreWebView2Controller::IsVisible = true` so Chromium's compositor & `Page.startScreencast`
/// stay 100% live while portaled overlays receive all mouse hover, click, and wheel events.
#[tauri::command]
pub async fn webview2_bridge_set_visible(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    surface_id: String,
    target_label: String,
    visible: bool,
    generation: u64,
) -> Result<bool, String> {
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(windows))]
    {
        let _ = (app, state, surface_id, visible, generation);
        Ok(false)
    }

    #[cfg(windows)]
    {
        use tauri::Manager;

        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;

        if !visible && !state.mark_swapped(&surface_id, &target_label, generation) {
            return Ok(false);
        }

        let main_window = app.get_window("main");
        let scale = main_window
            .as_ref()
            .and_then(|w| w.scale_factor().ok())
            .unwrap_or(1.0);
        let main_hwnd_raw = main_window
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
            .unwrap_or(0);
        let swap_app = app.clone();
        let swap_surface = surface_id.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<bool, String>>();
        let dispatch_res = child.with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            let res = (|| -> Result<bool, String> {
                let state = swap_app.state::<WebView2BridgeState>();
                if !state.is_surface_hidden(&swap_surface, &target_label, generation) {
                    return Ok(false);
                }
                unsafe {
                    let controller = platform.controller();
                    let mut hwnd = std::mem::zeroed();
                    controller
                        .ParentWindow(&mut hwnd)
                        .map_err(|e| format!("ParentWindow failed: {e}"))?;
                    let child_hwnd = hwnd.0;
                    if child_hwnd.is_null() {
                        return Err("child_hwnd_null".to_string());
                    }

                    if !visible {
                        if let Some(bounds) = win32_park::current_child_bounds(child_hwnd) {
                            state.remember_parked_bounds(&target_label, bounds);
                        }
                        // Keep controller visible (compositor live for Page.startScreencast!) while
                        // moving WRY_WEBVIEW offscreen so it never paints or steals mouse hits.
                        let _ = controller.SetIsVisible(true);
                        let ok = win32_park::SetWindowPos(
                            child_hwnd,
                            std::ptr::null_mut(),
                            win32_park::PARK_OFFSCREEN_COORD,
                            win32_park::PARK_OFFSCREEN_COORD,
                            0,
                            0,
                            win32_park::SWP_NOSIZE
                                | win32_park::SWP_NOZORDER
                                | win32_park::SWP_NOACTIVATE,
                        );
                        if ok == 0 {
                            return Err("SetWindowPos(park) failed".to_string());
                        }
                    } else {
                        // Validate everything before un-parking, so a failed restore never leaves
                        // the view visible at its parked or stale bounds.
                        let Some(bounds @ (_, _, w, h)) = state.saved_target_bounds(&target_label)
                        else {
                            return Err("missing_restore_bounds".to_string());
                        };
                        let repark = || {
                            win32_park::SetWindowPos(
                                child_hwnd,
                                std::ptr::null_mut(),
                                win32_park::PARK_OFFSCREEN_COORD,
                                win32_park::PARK_OFFSCREEN_COORD,
                                0,
                                0,
                                win32_park::SWP_NOSIZE
                                    | win32_park::SWP_NOZORDER
                                    | win32_park::SWP_NOACTIVATE,
                            )
                        };
                        controller
                            .SetIsVisible(true)
                            .map_err(|_| "set_visible_failed".to_string())?;
                        let dpi = win32_park::GetDpiForWindow(child_hwnd);
                        let scale = if dpi >= 96 { dpi as f64 / 96.0 } else { scale };
                        win32_park::apply_combined_region_subtree(
                            main_hwnd_raw as *mut std::ffi::c_void,
                            child_hwnd,
                            w,
                            h,
                            scale,
                            state.target_corner_radii(&target_label),
                            &state.active_cutouts(&target_label),
                        );
                        if !move_webview_to_bounds(&controller, child_hwnd, bounds) {
                            // Roll back: keep the view parked rather than visible at stale bounds.
                            repark();
                            return Err("restore_bounds_failed".to_string());
                        }
                        // Stale generations were already rejected by `is_surface_hidden` above,
                        // before anything moved. A newer hide that raced in is queued behind us
                        // on this thread and parks the view again; see `finish_restore`.
                        let completed = state.finish_restore(&swap_surface, generation);
                        let _ = controller.NotifyParentWindowPositionChanged();
                        return Ok(completed);
                    }
                    Ok(true)
                }
            })();
            let _ = tx.send(res);
        });

        if dispatch_res.is_err() {
            if !visible {
                let _ = state.clear_hidden_if_generation(&surface_id, generation);
            }
            return Err("operation_failed".to_string());
        }

        match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
            Ok(Ok(Ok(applied))) => Ok(applied),
            Ok(Ok(Err(e))) => {
                if !visible {
                    let _ = state.clear_hidden_if_generation(&surface_id, generation);
                }
                Err(e)
            }
            Ok(Err(_)) | Err(_) => {
                if !visible {
                    let _ = state.clear_hidden_if_generation(&surface_id, generation);
                }
                Err("set_visible_timed_out".to_string())
            }
        }
    }
}

/// Applies or clears exact rounded-rectangle `SetWindowRgn` cutouts on `WRY_WEBVIEW` for
/// intersecting un-dimmed popovers/dropdowns, keeping the rest of the pane as live native WebView2.
#[tauri::command]
pub async fn webview2_bridge_set_cutouts(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    surface_id: String,
    target_label: String,
    cutouts: Vec<CutoutRectPx>,
    generation: u64,
) -> Result<bool, String> {
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(windows))]
    {
        let _ = (app, state, surface_id, cutouts, generation);
        Ok(false)
    }

    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use tauri::Manager;

        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;

        let installing_cutouts = !cutouts.is_empty();
        if !state.update_cutouts_for_surface(&surface_id, &target_label, generation, cutouts) {
            return Ok(false);
        }

        let Some(main_window) = app.get_window("main") else {
            return Ok(true);
        };
        let scale = main_window.scale_factor().unwrap_or(1.0);
        let main_hwnd_raw = main_window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        if main_hwnd_raw == 0 {
            return Ok(true);
        }

        let swap_app = app.clone();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let dispatch_res = child.with_webview(move |platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            let res = (|| -> Result<(), String> {
                let state = swap_app.state::<WebView2BridgeState>();
                let fallback_bounds = state.saved_target_bounds(&target_label);
                let corner_radii = state.target_corner_radii(&target_label);
                let cutouts = state.active_cutouts(&target_label);
                unsafe {
                    let controller = platform.controller();
                    let mut hwnd = std::mem::zeroed();
                    controller
                        .ParentWindow(&mut hwnd)
                        .map_err(|e| format!("ParentWindow failed: {e}"))?;
                    let target_raw = hwnd.0 as isize;
                    if target_raw == 0 || target_raw == main_hwnd_raw {
                        return Err("invalid_child_hwnd".to_string());
                    }
                    let child_hwnd = target_raw as *mut c_void;
                    let dpi = win32_park::GetDpiForWindow(child_hwnd);
                    let eff_scale = if dpi >= 96 { dpi as f64 / 96.0 } else { scale };
                    let (mut phys_w, mut phys_h) = {
                        let mut ctrl_bounds = std::mem::zeroed();
                        if controller.Bounds(&mut ctrl_bounds).is_ok() {
                            (
                                ctrl_bounds.right - ctrl_bounds.left,
                                ctrl_bounds.bottom - ctrl_bounds.top,
                            )
                        } else {
                            (0, 0)
                        }
                    };
                    if phys_w <= 1 || phys_h <= 1 {
                        let mut client = win32_park::WinRect::default();
                        if win32_park::GetClientRect(child_hwnd, &mut client) != 0 {
                            phys_w = client.right - client.left;
                            phys_h = client.bottom - client.top;
                        }
                    }
                    let restore_bounds = fallback_bounds.filter(|_| {
                        installing_cutouts
                            && state.is_surface_hidden(&surface_id, &target_label, generation)
                            && state
                                .clear_hidden_if_generation(&surface_id, generation)
                                .is_some()
                    });
                    if let Some((_, _, fw, fh)) = restore_bounds
                        .or_else(|| fallback_bounds.filter(|_| phys_w <= 1 || phys_h <= 1))
                    {
                        (phys_w, phys_h) = (fw, fh);
                    }
                    win32_park::apply_combined_region_subtree(
                        main_hwnd_raw as *mut c_void,
                        child_hwnd,
                        phys_w,
                        phys_h,
                        eff_scale,
                        corner_radii,
                        &cutouts,
                    );
                    if let Some(bounds) = restore_bounds {
                        move_webview_to_bounds(&controller, child_hwnd, bounds);
                        let _ = controller.NotifyParentWindowPositionChanged();
                    }
                    Ok(())
                }
            })();
            let _ = tx.send(res);
        });

        if dispatch_res.is_err() {
            return Err("operation_failed".to_string());
        }

        match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
            Ok(Ok(Ok(()))) => Ok(true),
            Ok(Ok(Err(e))) => Err(e),
            Ok(Err(_)) | Err(_) => Err("set_cutouts_timed_out".to_string()),
        }
    }
}

/// IPC payload for [`webview2_bridge_start_screencast`], sent from JS as `{ request: { ... } }`.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreencastRequest {
    pub surface_id: String,
    pub target_label: String,
    pub mode: CaptureMode,
    pub logical_width: f64,
    pub logical_height: f64,
    pub generation: u64,
}

/// Starts or updates CDP `Page.startScreencast` while `surface_id` is swapped under an overlay.
#[tauri::command]
pub async fn webview2_bridge_start_screencast(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    request: ScreencastRequest,
) -> Result<bool, String> {
    let ScreencastRequest {
        surface_id,
        target_label,
        mode,
        logical_width,
        logical_height,
        generation,
    } = request;
    require_main_preview_target(&webview, &target_label)?;

    #[cfg(not(windows))]
    {
        let _ = (
            app,
            state,
            surface_id,
            mode,
            logical_width,
            logical_height,
            generation,
        );
        Ok(false)
    }

    #[cfg(windows)]
    {
        use tauri::Manager;
        let child = app
            .get_webview(&target_label)
            .ok_or_else(|| "unknown_target".to_string())?;

        if !state.mark_screencast_active(&surface_id, &target_label, generation) {
            return Ok(false);
        }

        ensure_screencast_receiver_registered(&state, &app, &child, &target_label)?;
        let dpr = if mode == CaptureMode::Popover {
            app.get_window("main")
                .and_then(|w| w.scale_factor().ok())
                .filter(|s| s.is_finite() && *s > 0.0)
                .unwrap_or(1.0)
        } else {
            1.0
        };
        let (max_w, max_h) =
            compute_screencast_dimensions(mode, logical_width * dpr, logical_height * dpr);
        let quality = match mode {
            CaptureMode::Popover => POPOVER_SCREENCAST_JPEG_QUALITY,
            CaptureMode::Modal => SCREENCAST_JPEG_QUALITY,
        };
        let params = serde_json::json!({
            "format": "jpeg",
            "quality": quality,
            "maxWidth": max_w,
            "maxHeight": max_h,
            "everyNthFrame": SCREENCAST_EVERY_NTH_FRAME,
        })
        .to_string();

        call_cdp_batch_fire_and_forget(
            &child,
            vec![
                (
                    "Emulation.setFocusEmulationEnabled",
                    r#"{"enabled":true}"#.to_string(),
                ),
                ("Page.startScreencast", params),
            ],
            move || {
                app.state::<WebView2BridgeState>()
                    .has_active_screencast(&target_label, Some((&surface_id, generation)))
            },
        )?;
        Ok(true)
    }
}

/// Stops CDP `Page.stopScreencast` if `surface_id` matches `generation`.
#[tauri::command]
pub async fn webview2_bridge_stop_screencast(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, WebView2BridgeState>,
    surface_id: String,
    target_label: String,
    generation: u64,
) -> Result<(), String> {
    require_main_preview_target(&webview, &target_label)?;

    let should_stop = state.clear_screencast_if_generation(&surface_id, &target_label, generation);

    #[cfg(windows)]
    if should_stop {
        use tauri::Manager;

        if let Some(child) = tauri::Manager::get_webview(&app, &target_label) {
            let _ = call_cdp_batch_fire_and_forget(
                &child,
                vec![
                    ("Page.stopScreencast", "{}".to_string()),
                    (
                        "Emulation.setFocusEmulationEnabled",
                        r#"{"enabled":false}"#.to_string(),
                    ),
                ],
                move || {
                    !app.state::<WebView2BridgeState>()
                        .has_active_screencast(&target_label, None)
                },
            );
        }
    }
    #[cfg(not(windows))]
    let _ = (app, should_stop);

    Ok(())
}

/// Forwards a wheel scroll event over the swap `<canvas>` directly into Chromium via CDP `Input.dispatchMouseEvent`.
#[tauri::command]
pub async fn webview2_bridge_dispatch_wheel(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
    x: f64,
    y: f64,
    delta_x: f64,
    delta_y: f64,
) -> Result<(), String> {
    require_main_preview_target(&webview, &target_label)?;
    if !x.is_finite() || !y.is_finite() || !delta_x.is_finite() || !delta_y.is_finite() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        let Some(child) = app.get_webview(&target_label) else {
            return Ok(());
        };
        let params = serde_json::json!({
            "type": "mouseWheel",
            "x": x.max(0.0),
            "y": y.max(0.0),
            "deltaX": delta_x,
            "deltaY": delta_y,
        })
        .to_string();
        let _ = call_cdp_fire_and_forget(&child, "Input.dispatchMouseEvent", &params);
    }
    #[cfg(not(windows))]
    let _ = (app, x, y, delta_x, delta_y);
    Ok(())
}

/// Forwards a primary mouse click on the swap `<canvas>` directly into Chromium via CDP `Input.dispatchMouseEvent`.
#[tauri::command]
pub async fn webview2_bridge_dispatch_click(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    target_label: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    require_main_preview_target(&webview, &target_label)?;
    if !x.is_finite() || !y.is_finite() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        let Some(child) = app.get_webview(&target_label) else {
            return Ok(());
        };
        let cx = x.max(0.0);
        let cy = y.max(0.0);
        let move_params = serde_json::json!({
            "type": "mouseMoved",
            "x": cx,
            "y": cy,
        })
        .to_string();
        let down_params = serde_json::json!({
            "type": "mousePressed",
            "x": cx,
            "y": cy,
            "button": "left",
            "clickCount": 1,
        })
        .to_string();
        let up_params = serde_json::json!({
            "type": "mouseReleased",
            "x": cx,
            "y": cy,
            "button": "left",
            "clickCount": 1,
        })
        .to_string();
        let _ = call_cdp_batch_fire_and_forget(
            &child,
            vec![
                ("Input.dispatchMouseEvent", move_params),
                ("Input.dispatchMouseEvent", down_params),
                ("Input.dispatchMouseEvent", up_params),
            ],
            || true,
        );
    }
    #[cfg(not(windows))]
    let _ = (app, x, y);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_screencast_dimensions_scales_overlay_swaps_to_quarter_with_64px_floor() {
        assert_eq!(
            compute_screencast_dimensions(CaptureMode::Modal, 1200.0, 800.0),
            (300, 200)
        );
        assert_eq!(
            compute_screencast_dimensions(CaptureMode::Popover, 1200.0, 800.0),
            (1200, 800)
        );
        assert_eq!(
            compute_screencast_dimensions(CaptureMode::Popover, 9999.0, 5000.0),
            (2048, 2048)
        );
        assert_eq!(
            compute_screencast_dimensions(CaptureMode::Popover, 40.0, 30.0),
            (64, 64)
        );
        assert_eq!(
            compute_screencast_dimensions(CaptureMode::Modal, f64::NAN, -5.0),
            (64, 64)
        );
    }

    #[test]
    fn swapped_surface_state_isolates_stale_generations() {
        let state = WebView2BridgeState::default();
        assert!(!state.is_target_swapped("preview-0"));

        assert!(state.mark_screencast_active("browser-preview", "preview-0", 1));
        assert!(!state.is_target_swapped("preview-0"));
        assert!(state.mark_swapped("browser-preview", "preview-0", 1));
        assert!(state.is_target_swapped("preview-0"));
        assert!(state.mark_swapped("browser-preview", "preview-0", 2));
        assert!(!state.mark_swapped("browser-preview", "preview-0", 1));
        assert!(!state.mark_screencast_active("browser-preview", "preview-0", 1));

        // Stale gen 1 cannot clear gen 2.
        assert_eq!(state.clear_hidden_if_generation("browser-preview", 1), None);
        assert!(!state.clear_screencast_if_generation("browser-preview", "preview-0", 1));
        assert!(state.is_target_swapped("preview-0"));

        // Start screencast on gen 2, then unhide first (swap-out order), then stop screencast.
        assert!(state.mark_screencast_active("browser-preview", "preview-0", 2));
        assert_eq!(
            state.clear_hidden_if_generation("browser-preview", 2),
            Some(("preview-0".to_string(), true))
        );
        assert!(!state.is_target_swapped("preview-0"));
        assert!(state.clear_screencast_if_generation("browser-preview", "preview-0", 2));
        assert!(!state.clear_screencast_if_generation("browser-preview", "preview-0", 2));
    }

    #[cfg(windows)]
    #[test]
    fn restore_completes_when_a_hide_races_between_owner_check_and_clear() {
        // Newer hide marks generation 2 after the gen-1 restore passed its owner check.
        let state = WebView2BridgeState::default();
        assert!(state.mark_swapped("surface", "preview-0", 1));
        assert!(state.is_surface_hidden("surface", "preview-0", 1));
        assert!(state.mark_swapped("surface", "preview-0", 2));
        assert!(state.finish_restore("surface", 1));
        // The successor's park is untouched, and its own restore still clears it.
        assert!(state.is_target_swapped("preview-0"));
        assert!(state.is_surface_hidden("surface", "preview-0", 2));
        assert!(state.finish_restore("surface", 2));
        assert!(!state.is_target_swapped("preview-0"));

        // `stop_for_target` style removal between the check and the clear.
        let state = WebView2BridgeState::default();
        assert!(state.mark_swapped("surface", "preview-0", 1));
        assert!(state.is_surface_hidden("surface", "preview-0", 1));
        let _ = state.drain_swaps();
        assert!(state.finish_restore("surface", 1));
        assert!(!state.is_target_swapped("preview-0"));
        // A fresh hide can claim the surface again afterwards.
        assert!(state.mark_swapped("surface", "preview-0", 2));
    }

    #[test]
    fn replacement_generation_keeps_the_native_park_until_current_restore() {
        let state = WebView2BridgeState::default();
        assert!(state.mark_swapped("first", "preview-0", 1));
        assert!(state.mark_screencast_active("first", "preview-0", 2));
        assert!(state.is_target_swapped("preview-0"));
        assert_eq!(state.clear_hidden_if_generation("first", 1), None);
        assert!(state.is_target_swapped("preview-0"));
        assert_eq!(
            state.clear_hidden_if_generation("first", 2),
            Some(("preview-0".to_string(), true))
        );
        assert!(!state.is_target_swapped("preview-0"));
    }

    #[test]
    fn mount_cleanup_is_target_scoped_until_document_reset() {
        let state = WebView2BridgeState::default();
        let cutout = CutoutRectPx {
            x: 3,
            y: 4,
            width: 20,
            height: 30,
            radius: 5,
        };
        assert!(state.mark_swapped("first", "preview-0", 3));
        assert!(state.mark_screencast_active("first", "preview-0", 3));
        assert!(state.update_cutouts_for_surface("second", "preview-1", 3, vec![cutout.clone()]));
        assert!(!state.mark_swapped("second", "preview-0", 4));
        assert!(!state.update_cutouts_for_surface("first", "preview-1", 3, vec![]));
        assert_eq!(
            state.clear_hidden_if_generation("first", 3),
            Some(("preview-0".into(), true))
        );
        assert!(state.clear_screencast_if_generation("first", "preview-0", 3));
        assert_eq!(state.active_cutouts("preview-1"), vec![cutout]);

        assert!(state.mark_swapped("third", "preview-0", 1));
        assert!(state.mark_screencast_active("third", "preview-0", 1));
        assert_eq!(
            state.drain_swaps(),
            HashMap::from([
                ("preview-0".into(), (true, true)),
                ("preview-1".into(), (false, false))
            ])
        );
        assert!(!state.is_target_swapped("preview-0"));
        assert!(state.active_cutouts("preview-1").is_empty());
        assert!(state.mark_swapped("replacement", "preview-0", 1));
        assert_eq!(state.clear_hidden_if_generation("third", 1), None);
        assert!(state.is_target_swapped("preview-0"));
    }

    #[test]
    fn restore_uses_layout_geometry_instead_of_park_snapshot() {
        let state = WebView2BridgeState::default();
        state.remember_parked_bounds("preview-0", (100, 80, 400, 300));
        assert_eq!(
            state.saved_target_bounds("preview-0"),
            Some((100, 80, 400, 300))
        );
        state.set_target_bounds("preview-0", 120, 90, 420, 320);
        state.remember_parked_bounds("preview-0", (100, 80, 400, 300));
        assert!(state.mark_swapped("first", "preview-0", 1));
        state.set_target_bounds("preview-0", 150, 110, 500, 350);
        state.set_target_corner_radii("preview-0", (12.0, 18.0));
        assert_eq!(
            state.drain_swaps(),
            HashMap::from([("preview-0".into(), (true, false))])
        );
        assert_eq!(
            state.saved_target_bounds("preview-0"),
            Some((150, 110, 500, 350))
        );
        assert_eq!(state.target_corner_radii("preview-0"), (12.0, 18.0));
    }

    #[test]
    fn default_background_rgb_round_trips() {
        let state = WebView2BridgeState::default();
        assert_eq!(state.default_background_rgb(), (17, 16, 14));
        state.set_stored_background_rgb(250, 248, 243);
        assert_eq!(state.default_background_rgb(), (250, 248, 243));
    }

    #[test]
    fn screencast_request_deserializes_camel_case_and_rejects_unknown_fields() {
        let req: ScreencastRequest = serde_json::from_value(serde_json::json!({
            "surfaceId": "browser-preview-1",
            "targetLabel": "preview-0",
            "mode": "popover",
            "logicalWidth": 744.0,
            "logicalHeight": 755.0,
            "generation": 3
        }))
        .expect("valid request");
        assert_eq!(req.surface_id, "browser-preview-1");
        assert_eq!(req.target_label, "preview-0");
        assert_eq!(req.mode, CaptureMode::Popover);
        assert_eq!((req.logical_width, req.logical_height), (744.0, 755.0));
        assert_eq!(req.generation, 3);
        assert!(
            serde_json::from_value::<ScreencastRequest>(serde_json::json!({
                "surfaceId": "s", "targetLabel": "preview-0", "mode": "modal",
                "logicalWidth": 1.0, "logicalHeight": 1.0, "generation": 1, "extra": true
            }))
            .is_err()
        );
    }

    #[test]
    fn saved_target_bounds_ignores_offscreen_parking_coords() {
        let state = WebView2BridgeState::default();
        state.set_target_bounds("preview-0", 500, 120, 744, 755);
        assert_eq!(
            state.saved_target_bounds("preview-0"),
            Some((500, 120, 744, 755))
        );
        state.set_target_bounds("preview-0", -32_000, -32_000, 744, 755);
        assert_eq!(
            state.saved_target_bounds("preview-0"),
            Some((500, 120, 744, 755))
        );
        state.set_target_bounds("preview-0", 600, 140, 0, 755);
        assert_eq!(
            state.saved_target_bounds("preview-0"),
            Some((500, 120, 744, 755))
        );
    }

    #[test]
    fn cutouts_track_per_target_without_marking_swapped_and_reject_stale_generations() {
        let state = WebView2BridgeState::default();
        let rect1 = CutoutRectPx {
            x: 12,
            y: 4,
            width: 220,
            height: 310,
            radius: 14,
        };
        assert!(state.update_cutouts_for_surface("s1", "preview-0", 2, vec![rect1.clone()]));
        assert!(!state.is_target_swapped("preview-0"));
        assert_eq!(state.active_cutouts("preview-0"), vec![rect1.clone()]);

        // Stale generation 1 cannot overwrite or clear generation 2 cutouts.
        assert!(!state.update_cutouts_for_surface("s1", "preview-0", 1, vec![]));
        assert_eq!(state.active_cutouts("preview-0"), vec![rect1.clone()]);

        // Matching generation 2 clears cleanly.
        assert!(state.update_cutouts_for_surface("s1", "preview-0", 2, vec![]));
        assert!(state.active_cutouts("preview-0").is_empty());

        // A late in-flight cutout from the already-cleared generation 2 cannot resurrect the hole.
        assert!(!state.update_cutouts_for_surface("s1", "preview-0", 2, vec![rect1.clone()]));
        assert!(state.active_cutouts("preview-0").is_empty());

        // A newer generation 3 can install cutouts again.
        assert!(state.update_cutouts_for_surface("s1", "preview-0", 3, vec![rect1.clone()]));
        assert_eq!(state.active_cutouts("preview-0"), vec![rect1]);
    }
}
