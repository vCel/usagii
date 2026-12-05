//! S11.8a â€” DevTools docking spike (R10, spec Amendment A1.3).
//!
//! Question: after `open_devtools()` on a `preview-<n>` child webview, can the
//! in-process DevTools top-level window be found (owning process + class/title)
//! and re-parented into the main window with Win32 `SetParent` (WS_CHILD,
//! chrome stripped), sized by the slot bounds, with correct focus, DPI and
//! z-order, and clean teardown?
//!
//! This module is intentionally split:
//! - pure logic (window-match predicate, style-flag math, DPI bounds scaling,
//!   teardown state machine) with unit tests that need no window;
//! - a `#[cfg(windows)]` Win32 adapter (`Win32DockBackend`) using
//!   `windows-sys/Win32_UI_WindowsAndMessaging`. It is not wired to any
//!   command yet; wiring waits on a live GO recorded in devtools-dock-spike.md.
//!
//! No capability, no debug port, never targets `main`.

use crate::preview_tabs::is_preview_tab_label;

/// Inputs used to decide whether a top-level HWND is the DevTools window for a
/// given preview tab. Kept as plain data so the matcher is unit-testable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowCandidate {
    pub owning_pid: u32,
    pub class_name: String,
    pub title: String,
    pub visible: bool,
}

/// Decision for a candidate window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockMatch {
    Match,
    WrongProcess,
    WrongClass,
    WrongTitle,
    Hidden,
}

/// DevTools windows for WebView2 are top-level windows owned by the app process
/// with a class/title containing the DevTools marker. Matching is conservative:
/// process first, then a case-insensitive class/title marker that includes the
/// tab label. This predicate never matches the `main` label.
pub fn match_devtools_window(
    candidate: &WindowCandidate,
    process_pid: u32,
    tab_label: &str,
) -> DockMatch {
    if !is_preview_tab_label(tab_label) || tab_label == "main" {
        return DockMatch::WrongTitle;
    }
    if candidate.owning_pid != process_pid {
        return DockMatch::WrongProcess;
    }
    // WebView2/Chrome devtools windows use the Chrome_WidgetWin_1 class; keep
    // the class check permissive and rely on the DevTools title marker.
    let class = candidate.class_name.to_ascii_lowercase();
    if !class.contains("devtools")
        && !class.contains("webview")
        && !class.contains("chrome_widgetwin")
    {
        return DockMatch::WrongClass;
    }
    let title = candidate.title.to_ascii_lowercase();
    if !title.contains("devtools") || !title.contains(&tab_label.to_ascii_lowercase()) {
        return DockMatch::WrongTitle;
    }
    if !candidate.visible {
        return DockMatch::Hidden;
    }
    DockMatch::Match
}

/// Style flags applied to the DevTools window when re-parented: WS_CHILD, no
/// caption, no border, no popup. The old-style value is returned for restore.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DockStyle {
    pub add: u32,
    pub remove: u32,
}

pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_THICKFRAME: u32 = 0x0004_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_POPUP: u32 = 0x8000_0000;

pub fn dock_style() -> DockStyle {
    DockStyle {
        add: WS_CHILD,
        remove: WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_POPUP,
    }
}

pub fn apply_style(original: u32, style: DockStyle) -> u32 {
    (original | style.add) & !style.remove
}

/// DPI scaling of logical slot bounds. WebView2 slot bounds are logical pixels;
/// Win32 SetWindowPos takes physical pixels. Scale uses percent / 96.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScaledBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub fn scale_bounds(x: f64, y: f64, width: f64, height: f64, dpi_percent: u32) -> ScaledBounds {
    let factor = (dpi_percent as f64 / 96.0).max(0.01);
    let round = |v: f64| -> i32 { (v * factor).round() as i32 };
    ScaledBounds {
        x: round(x),
        y: round(y),
        width: round(width).max(1),
        height: round(height).max(1),
    }
}

/// Teardown state machine: a docked DevTools window must be undone on tab
/// switch, tab close and app exit; a failed dock must not leave stale state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockState {
    Undocked,
    Docked { tab_id_index: usize },
    Failed(&'static str),
}

pub fn apply_event(state: DockState, event: DockEvent) -> DockState {
    match (state, event) {
        (DockState::Undocked, DockEvent::DockOk { tab_index }) => DockState::Docked {
            tab_id_index: tab_index,
        },
        (DockState::Undocked, DockEvent::DockFailed(code)) => DockState::Failed(code),
        (DockState::Docked { .. }, DockEvent::TabSwitched { new_index }) => DockState::Docked {
            tab_id_index: new_index,
        },
        (
            DockState::Docked { .. },
            DockEvent::TabClosed | DockEvent::WindowClosed | DockEvent::AppExit,
        ) => DockState::Undocked,
        (DockState::Failed(_), DockEvent::Retry) => DockState::Undocked,
        (other, _) => other,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockEvent {
    DockOk { tab_index: usize },
    DockFailed(&'static str),
    TabSwitched { new_index: usize },
    TabClosed,
    WindowClosed,
    AppExit,
    Retry,
}

/// The seam the Windows implementation fills. Result codes are fixed strings,
/// never raw Win32 messages or secrets.
pub trait DevToolsDockBackend {
    fn find_devtools_window(&self, pid: u32, tab_label: &str) -> Result<u64, String>;
    fn reparent(&self, hwnd: u64, parent_hwnd: u64, bounds: ScaledBounds) -> Result<(), String>;
    fn restore_style(&self, hwnd: u64, original_style: u32) -> Result<(), String>;
    fn set_focus(&self, hwnd: u64) -> Result<(), String>;
    fn bring_to_front(&self, hwnd: u64) -> Result<(), String>;
    fn destroy(&self, hwnd: u64) -> Result<(), String>;
}

/// Test double: no window required.
pub struct FakeDockBackend {
    pub found: Option<u64>,
    pub fail_code: Option<&'static str>,
}

impl DevToolsDockBackend for FakeDockBackend {
    fn find_devtools_window(&self, _pid: u32, _tab_label: &str) -> Result<u64, String> {
        self.found.ok_or_else(|| "window_not_found".to_string())
    }
    fn reparent(&self, _hwnd: u64, _parent: u64, _bounds: ScaledBounds) -> Result<(), String> {
        match self.fail_code {
            Some(code) => Err(code.to_string()),
            None => Ok(()),
        }
    }
    fn restore_style(&self, _hwnd: u64, _style: u32) -> Result<(), String> {
        Ok(())
    }
    fn set_focus(&self, _hwnd: u64) -> Result<(), String> {
        Ok(())
    }
    fn bring_to_front(&self, _hwnd: u64) -> Result<(), String> {
        Ok(())
    }
    fn destroy(&self, _hwnd: u64) -> Result<(), String> {
        Ok(())
    }
}

/// Runs a full dock attempt through the seam and returns the resulting state.
pub fn attempt_dock<B: DevToolsDockBackend>(
    backend: &B,
    pid: u32,
    tab_label: &str,
    parent_hwnd: u64,
    bounds: ScaledBounds,
    tab_index: usize,
) -> DockState {
    if !is_preview_tab_label(tab_label) || tab_label == "main" {
        return apply_event(
            DockState::Undocked,
            DockEvent::DockFailed("forbidden_target"),
        );
    }
    let hwnd = match backend.find_devtools_window(pid, tab_label) {
        Ok(hwnd) => hwnd,
        Err(_) => {
            return apply_event(
                DockState::Undocked,
                DockEvent::DockFailed("window_not_found"),
            )
        }
    };
    match backend.reparent(hwnd, parent_hwnd, bounds) {
        Ok(()) => apply_event(DockState::Undocked, DockEvent::DockOk { tab_index }),
        Err(code) => apply_event(DockState::Undocked, DockEvent::DockFailed(leak_code(&code))),
    }
}

/// Only fixed codes cross this boundary; a raw string is mapped to a code.
pub fn leak_code(raw: &str) -> &'static str {
    match raw {
        "window_not_found" => "window_not_found",
        "missing_win32_feature" => "missing_win32_feature",
        "forbidden_target" => "forbidden_target",
        _ => "operation_failed",
    }
}

/// Matches against a process family instead of a single pid. WebView2 hosts
/// its browser UI (including the DevTools window) in `msedgewebview2.exe`
/// processes, so the app pid alone is not sufficient.
pub fn match_devtools_window_in_family(
    candidate: &WindowCandidate,
    family: &[u32],
    tab_label: &str,
) -> DockMatch {
    let pid = if family.contains(&candidate.owning_pid) {
        candidate.owning_pid
    } else {
        // Any pid that cannot equal the candidate's forces WrongProcess while
        // keeping the label/class/title checks in one predicate.
        candidate.owning_pid.wrapping_add(1)
    };
    match_devtools_window(candidate, pid, tab_label)
}

/// Adds `pid` to `family` once; order of first appearance is preserved.
pub fn add_family_pid(family: &mut Vec<u32>, pid: u32) {
    if pid != 0 && !family.contains(&pid) {
        family.push(pid);
    }
}

/// Converts a Tauri/WebView2 scale factor (1.0, 1.5, 2.0) into the DPI value
/// `scale_bounds` expects (96, 144, 192). Non-finite or non-positive input
/// falls back to 96 so a bad reading never collapses the window.
pub fn dpi_from_scale_factor(scale_factor: f64) -> u32 {
    if !scale_factor.is_finite() || scale_factor <= 0.0 {
        return 96;
    }
    (scale_factor * 96.0).round().clamp(1.0, 96.0 * 8.0) as u32
}

/// What the Win32 layer must do for a lifecycle event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TeardownAction {
    None,
    RestoreAndClose,
}

/// A docked DevTools window belongs to the webview it was opened for, so a tab
/// switch tears it down too; leaving it docked would show the old tab's
/// DevTools over the new page.
pub fn teardown_action(state: DockState, event: DockEvent) -> TeardownAction {
    match (state, event) {
        (
            DockState::Docked { .. },
            DockEvent::TabSwitched { .. }
            | DockEvent::TabClosed
            | DockEvent::WindowClosed
            | DockEvent::AppExit,
        ) => TeardownAction::RestoreAndClose,
        _ => TeardownAction::None,
    }
}

/// Executes the teardown for `event` through the seam. Close is attempted even
/// when the style restore fails so no orphaned DevTools window survives.
pub fn run_teardown<B: DevToolsDockBackend>(
    backend: &B,
    state: DockState,
    event: DockEvent,
    hwnd: u64,
    original_style: u32,
) -> DockState {
    match teardown_action(state, event) {
        TeardownAction::None => apply_event(state, event),
        TeardownAction::RestoreAndClose => {
            let restored = backend.restore_style(hwnd, original_style);
            let closed = backend.destroy(hwnd);
            match (restored, closed) {
                (Ok(()), Ok(())) => DockState::Undocked,
                (Err(code), _) | (_, Err(code)) => DockState::Failed(leak_code(&code)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(pid: u32, tab: &str) -> WindowCandidate {
        WindowCandidate {
            owning_pid: pid,
            class_name: "Chrome_WidgetWin_1".to_string(),
            title: format!("DevTools - {tab}"),
            visible: true,
        }
    }

    #[test]
    fn matcher_requires_process_class_title_visibility_and_preview_label() {
        assert_eq!(
            match_devtools_window(&candidate(42, "preview-0"), 42, "preview-0"),
            DockMatch::Match
        );
        assert_eq!(
            match_devtools_window(&candidate(43, "preview-0"), 42, "preview-0"),
            DockMatch::WrongProcess
        );
        assert_eq!(
            match_devtools_window(&candidate(42, "main"), 42, "preview-0"),
            DockMatch::WrongTitle
        );
        assert_eq!(
            match_devtools_window(&candidate(42, "preview-0"), 42, "main"),
            DockMatch::WrongTitle
        );
        let mut hidden = candidate(42, "preview-0");
        hidden.visible = false;
        assert_eq!(
            match_devtools_window(&hidden, 42, "preview-0"),
            DockMatch::Hidden
        );
        let mut wrong_class = candidate(42, "preview-0");
        wrong_class.class_name = "NotABrowser".to_string();
        assert_eq!(
            match_devtools_window(&wrong_class, 42, "preview-0"),
            DockMatch::WrongClass
        );
    }

    #[test]
    fn style_math_strips_chrome_and_adds_child() {
        let style = dock_style();
        let original = WS_POPUP | WS_CAPTION | WS_THICKFRAME | 0x1000_0000;
        let docked = apply_style(original, style);
        assert_eq!(docked & WS_CHILD, WS_CHILD);
        assert_eq!(docked & WS_CAPTION, 0);
        assert_eq!(docked & WS_THICKFRAME, 0);
        assert_eq!(docked & WS_POPUP, 0);
        assert_eq!(docked & 0x1000_0000, 0x1000_0000, "unrelated flags survive");
    }

    #[test]
    fn bounds_scale_at_100_150_200_dpi() {
        assert_eq!(
            scale_bounds(10.0, 20.0, 100.0, 200.0, 96),
            ScaledBounds {
                x: 10,
                y: 20,
                width: 100,
                height: 200
            }
        );
        assert_eq!(
            scale_bounds(10.0, 20.0, 100.0, 200.0, 144),
            ScaledBounds {
                x: 15,
                y: 30,
                width: 150,
                height: 300
            }
        );
        assert_eq!(
            scale_bounds(10.0, 20.0, 100.0, 200.0, 192),
            ScaledBounds {
                x: 20,
                y: 40,
                width: 200,
                height: 400
            }
        );
        assert_eq!(scale_bounds(0.0, 0.0, 0.0, 0.0, 96).width, 1);
    }

    #[test]
    fn teardown_state_machine_never_claims_pass_without_dock() {
        assert_eq!(
            apply_event(DockState::Undocked, DockEvent::DockOk { tab_index: 2 }),
            DockState::Docked { tab_id_index: 2 }
        );
        assert_eq!(
            apply_event(
                DockState::Docked { tab_id_index: 2 },
                DockEvent::TabSwitched { new_index: 5 }
            ),
            DockState::Docked { tab_id_index: 5 }
        );
        assert_eq!(
            apply_event(DockState::Docked { tab_id_index: 5 }, DockEvent::TabClosed),
            DockState::Undocked
        );
        assert_eq!(
            apply_event(
                DockState::Docked { tab_id_index: 5 },
                DockEvent::WindowClosed
            ),
            DockState::Undocked
        );
        assert_eq!(
            apply_event(DockState::Docked { tab_id_index: 5 }, DockEvent::AppExit),
            DockState::Undocked
        );
        assert_eq!(
            apply_event(DockState::Failed("window_not_found"), DockEvent::Retry),
            DockState::Undocked
        );
    }

    #[test]
    fn dock_attempt_refuses_main_and_reports_missing_window() {
        let ok_backend = FakeDockBackend {
            found: Some(123),
            fail_code: None,
        };
        assert_eq!(
            attempt_dock(
                &ok_backend,
                42,
                "preview-1",
                9,
                scale_bounds(0.0, 0.0, 10.0, 10.0, 96),
                1
            ),
            DockState::Docked { tab_id_index: 1 }
        );
        assert_eq!(
            attempt_dock(
                &ok_backend,
                42,
                "main",
                9,
                scale_bounds(0.0, 0.0, 10.0, 10.0, 96),
                1
            ),
            DockState::Failed("forbidden_target")
        );
        let missing = FakeDockBackend {
            found: None,
            fail_code: None,
        };
        assert_eq!(
            attempt_dock(
                &missing,
                42,
                "preview-1",
                9,
                scale_bounds(0.0, 0.0, 10.0, 10.0, 96),
                1
            ),
            DockState::Failed("window_not_found")
        );
    }

    #[test]
    fn family_matcher_accepts_any_family_pid_and_rejects_outsiders() {
        let family = [42, 7000, 7001];
        assert_eq!(
            match_devtools_window_in_family(&candidate(7001, "preview-0"), &family, "preview-0"),
            DockMatch::Match
        );
        assert_eq!(
            match_devtools_window_in_family(&candidate(9999, "preview-0"), &family, "preview-0"),
            DockMatch::WrongProcess
        );
        assert_eq!(
            match_devtools_window_in_family(&candidate(u32::MAX, "preview-0"), &[], "preview-0"),
            DockMatch::WrongProcess
        );
        assert_eq!(
            match_devtools_window_in_family(&candidate(7000, "preview-0"), &family, "main"),
            DockMatch::WrongTitle
        );
    }

    #[test]
    fn family_pids_are_deduplicated_and_zero_is_ignored() {
        let mut family = vec![42];
        add_family_pid(&mut family, 7000);
        add_family_pid(&mut family, 42);
        add_family_pid(&mut family, 0);
        add_family_pid(&mut family, 7000);
        assert_eq!(family, vec![42, 7000]);
    }

    #[test]
    fn scale_factor_maps_to_dpi_with_safe_fallback() {
        assert_eq!(dpi_from_scale_factor(1.0), 96);
        assert_eq!(dpi_from_scale_factor(1.25), 120);
        assert_eq!(dpi_from_scale_factor(1.5), 144);
        assert_eq!(dpi_from_scale_factor(2.0), 192);
        assert_eq!(dpi_from_scale_factor(0.0), 96);
        assert_eq!(dpi_from_scale_factor(f64::NAN), 96);
        assert_eq!(dpi_from_scale_factor(-1.0), 96);
        assert_eq!(
            scale_bounds(0.0, 0.0, 800.0, 600.0, dpi_from_scale_factor(1.5)).width,
            1200
        );
    }

    #[test]
    fn teardown_action_covers_switch_close_exit_only_when_docked() {
        let docked = DockState::Docked { tab_id_index: 1 };
        for event in [
            DockEvent::TabSwitched { new_index: 2 },
            DockEvent::TabClosed,
            DockEvent::WindowClosed,
            DockEvent::AppExit,
        ] {
            assert_eq!(
                teardown_action(docked, event),
                TeardownAction::RestoreAndClose
            );
            assert_eq!(
                teardown_action(DockState::Undocked, event),
                TeardownAction::None
            );
        }
        assert_eq!(
            teardown_action(docked, DockEvent::Retry),
            TeardownAction::None
        );
    }

    struct RecordingBackend {
        restore_fails: bool,
        calls: std::cell::RefCell<Vec<&'static str>>,
    }

    impl DevToolsDockBackend for RecordingBackend {
        fn find_devtools_window(&self, _pid: u32, _tab_label: &str) -> Result<u64, String> {
            Ok(1)
        }
        fn reparent(&self, _hwnd: u64, _parent: u64, _bounds: ScaledBounds) -> Result<(), String> {
            Ok(())
        }
        fn restore_style(&self, _hwnd: u64, _style: u32) -> Result<(), String> {
            self.calls.borrow_mut().push("restore");
            if self.restore_fails {
                Err("raw win32 detail".to_string())
            } else {
                Ok(())
            }
        }
        fn set_focus(&self, _hwnd: u64) -> Result<(), String> {
            Ok(())
        }
        fn bring_to_front(&self, _hwnd: u64) -> Result<(), String> {
            Ok(())
        }
        fn destroy(&self, _hwnd: u64) -> Result<(), String> {
            self.calls.borrow_mut().push("destroy");
            Ok(())
        }
    }

    #[test]
    fn run_teardown_restores_then_closes_and_closes_even_if_restore_fails() {
        let ok = RecordingBackend {
            restore_fails: false,
            calls: Default::default(),
        };
        let docked = DockState::Docked { tab_id_index: 0 };
        assert_eq!(
            run_teardown(&ok, docked, DockEvent::TabSwitched { new_index: 1 }, 5, 0),
            DockState::Undocked
        );
        assert_eq!(*ok.calls.borrow(), vec!["restore", "destroy"]);

        let failing = RecordingBackend {
            restore_fails: true,
            calls: Default::default(),
        };
        assert_eq!(
            run_teardown(&failing, docked, DockEvent::TabClosed, 5, 0),
            DockState::Failed("operation_failed")
        );
        assert_eq!(*failing.calls.borrow(), vec!["restore", "destroy"]);

        let idle = RecordingBackend {
            restore_fails: false,
            calls: Default::default(),
        };
        assert_eq!(
            run_teardown(&idle, DockState::Undocked, DockEvent::AppExit, 5, 0),
            DockState::Undocked
        );
        assert!(idle.calls.borrow().is_empty());
    }
}

/// Win32 adapter for the dock seam. Not wired to any command until a live GO
/// is recorded in devtools-dock-spike.md.
///
/// `parent_hwnd` is the main window. Its child windows are the WebView2 host
/// windows, whose owning pids form the process family searched for the
/// DevTools top-level window.
#[cfg(windows)]
pub struct Win32DockBackend {
    process_pid: u32,
    parent_hwnd: u64,
    original_styles: std::sync::Mutex<std::collections::HashMap<u64, u32>>,
}

#[cfg(windows)]
impl Win32DockBackend {
    pub fn new() -> Self {
        Self::with_parent(0)
    }

    pub fn with_parent(parent_hwnd: u64) -> Self {
        Self {
            process_pid: std::process::id(),
            parent_hwnd,
            original_styles: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }

    pub fn process_pid(&self) -> u32 {
        self.process_pid
    }

    /// Style recorded before the first dock of `hwnd`, to pass to `restore_style`.
    pub fn original_style(&self, hwnd: u64) -> Option<u32> {
        self.styles().get(&hwnd).copied()
    }

    /// App pid plus the owning pids of every child window of the parent.
    pub fn process_family(&self, pid: u32) -> Vec<u32> {
        win32::process_family(pid, self.parent_hwnd)
    }

    /// All top-level windows of the family, matched or not. Lets a live tester
    /// see the real DevTools class/title when `find_devtools_window` misses.
    pub fn family_candidates(&self, pid: u32) -> Vec<(u64, WindowCandidate)> {
        win32::family_candidates(&self.process_family(pid))
    }

    /// Re-applies slot bounds to an already docked window.
    pub fn set_bounds(&self, hwnd: u64, bounds: ScaledBounds) -> Result<(), String> {
        if !win32::is_window(hwnd) {
            return Err("window_not_found".to_string());
        }
        win32::place(hwnd, bounds, win32::MOVE_FLAGS)
    }

    fn styles(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<u64, u32>> {
        self.original_styles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(windows)]
impl DevToolsDockBackend for Win32DockBackend {
    fn find_devtools_window(&self, pid: u32, tab_label: &str) -> Result<u64, String> {
        let family = self.process_family(pid);
        win32::family_candidates(&family)
            .into_iter()
            .find(|(_, candidate)| {
                match_devtools_window_in_family(candidate, &family, tab_label) == DockMatch::Match
            })
            .map(|(hwnd, _)| hwnd)
            .ok_or_else(|| "window_not_found".to_string())
    }

    fn reparent(&self, hwnd: u64, parent_hwnd: u64, bounds: ScaledBounds) -> Result<(), String> {
        if hwnd == parent_hwnd || !win32::is_window(parent_hwnd) {
            return Err("forbidden_target".to_string());
        }
        if !win32::is_window(hwnd) {
            return Err("window_not_found".to_string());
        }
        let original = *self
            .styles()
            .entry(hwnd)
            .or_insert_with(|| win32::style(hwnd));
        let docked = apply_style(original, dock_style());
        let result = win32::dock(hwnd, parent_hwnd, docked, original, bounds);
        if result.is_err() {
            self.styles().remove(&hwnd);
        }
        result
    }

    fn restore_style(&self, hwnd: u64, original_style: u32) -> Result<(), String> {
        self.styles().remove(&hwnd);
        if !win32::is_window(hwnd) {
            return Ok(());
        }
        win32::undock(hwnd, original_style)
    }

    fn set_focus(&self, hwnd: u64) -> Result<(), String> {
        if !win32::is_window(hwnd) {
            return Err("window_not_found".to_string());
        }
        win32::focus(hwnd)
    }

    fn bring_to_front(&self, hwnd: u64) -> Result<(), String> {
        if !win32::is_window(hwnd) {
            return Err("window_not_found".to_string());
        }
        win32::raise(hwnd)
    }

    fn destroy(&self, hwnd: u64) -> Result<(), String> {
        self.styles().remove(&hwnd);
        if !win32::is_window(hwnd) {
            return Ok(());
        }
        win32::close(hwnd)
    }
}

#[cfg(windows)]
impl Default for Win32DockBackend {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(windows)]
mod win32 {
    use super::{add_family_pid, ScaledBounds, WindowCandidate};
    use windows_sys::Win32::Foundation::{GetLastError, SetLastError, BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, EnumWindows, GetAncestor, GetClassNameW, GetWindowLongPtrW,
        GetWindowTextW, GetWindowThreadProcessId, IsWindow, IsWindowVisible, PostMessageW,
        SetForegroundWindow, SetParent, SetWindowLongPtrW, SetWindowPos, GA_PARENT, GA_ROOT,
        GWL_STYLE, HWND_TOP, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW, WM_CLOSE,
    };

    // SetFocus lives in windows-sys `Win32_UI_Input_KeyboardAndMouse`, a feature
    // this spike may not enable; user32 is already linked by windows-sys.
    #[link(name = "user32")]
    extern "system" {
        fn SetFocus(hwnd: HWND) -> HWND;
    }

    pub const MOVE_FLAGS: u32 = SWP_NOACTIVATE | SWP_NOZORDER;

    fn to_hwnd(raw: u64) -> HWND {
        raw as usize as HWND
    }

    fn from_hwnd(hwnd: HWND) -> u64 {
        hwnd as usize as u64
    }

    pub fn is_window(raw: u64) -> bool {
        raw != 0 && unsafe { IsWindow(to_hwnd(raw)) } != 0
    }

    fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        pid
    }

    fn utf16_text(buf: &[u16], len: i32) -> String {
        let len = usize::try_from(len).unwrap_or(0).min(buf.len());
        String::from_utf16_lossy(&buf[..len])
    }

    fn candidate(hwnd: HWND) -> WindowCandidate {
        let mut class = [0u16; 256];
        let mut title = [0u16; 512];
        let (class_len, title_len, visible) = unsafe {
            (
                GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32),
                GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32),
                IsWindowVisible(hwnd) != 0,
            )
        };
        WindowCandidate {
            owning_pid: window_pid(hwnd),
            class_name: utf16_text(&class, class_len),
            title: utf16_text(&title, title_len),
            visible,
        }
    }

    unsafe extern "system" fn collect_hwnd(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: lparam is the `&mut Vec<u64>` passed by `enumerate`, which
        // outlives the synchronous Enum*Windows call.
        let out = &mut *(lparam as *mut Vec<u64>);
        out.push(from_hwnd(hwnd));
        1
    }

    fn enumerate(parent: Option<HWND>) -> Vec<u64> {
        let mut out: Vec<u64> = Vec::new();
        let lparam = &mut out as *mut Vec<u64> as LPARAM;
        unsafe {
            match parent {
                Some(parent) => EnumChildWindows(parent, Some(collect_hwnd), lparam),
                None => EnumWindows(Some(collect_hwnd), lparam),
            };
        }
        out
    }

    pub fn process_family(own_pid: u32, parent: u64) -> Vec<u32> {
        let mut family = Vec::new();
        add_family_pid(&mut family, own_pid);
        if is_window(parent) {
            for child in enumerate(Some(to_hwnd(parent))) {
                add_family_pid(&mut family, window_pid(to_hwnd(child)));
            }
        }
        family
    }

    pub fn family_candidates(family: &[u32]) -> Vec<(u64, WindowCandidate)> {
        enumerate(None)
            .into_iter()
            .map(|raw| (raw, candidate(to_hwnd(raw))))
            .filter(|(_, candidate)| family.contains(&candidate.owning_pid))
            .collect()
    }

    pub fn style(raw: u64) -> u32 {
        unsafe { GetWindowLongPtrW(to_hwnd(raw), GWL_STYLE) as u32 }
    }

    fn set_style(raw: u64, style: u32) {
        unsafe { SetWindowLongPtrW(to_hwnd(raw), GWL_STYLE, style as i32 as isize) };
    }

    fn parent_of(raw: u64) -> u64 {
        from_hwnd(unsafe { GetAncestor(to_hwnd(raw), GA_PARENT) })
    }

    pub fn place(raw: u64, bounds: ScaledBounds, flags: u32) -> Result<(), String> {
        let ok = unsafe {
            SetWindowPos(
                to_hwnd(raw),
                HWND_TOP,
                bounds.x,
                bounds.y,
                bounds.width,
                bounds.height,
                flags,
            )
        };
        if ok != 0 {
            Ok(())
        } else {
            Err("operation_failed".to_string())
        }
    }

    /// WS_CHILD must be set before SetParent; HWND_TOP puts the DevTools child
    /// above the sibling page-webview host so it is not hidden behind it.
    pub fn dock(
        raw: u64,
        parent: u64,
        docked_style: u32,
        original_style: u32,
        bounds: ScaledBounds,
    ) -> Result<(), String> {
        set_style(raw, docked_style);
        unsafe { SetParent(to_hwnd(raw), to_hwnd(parent)) };
        if parent_of(raw) != parent {
            set_style(raw, original_style);
            return Err("operation_failed".to_string());
        }
        if let Err(code) = place(
            raw,
            bounds,
            SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE,
        ) {
            let _ = undock(raw, original_style);
            return Err(code);
        }
        Ok(())
    }

    /// SetParent docs: detach first, then restore WS_POPUP / clear WS_CHILD.
    pub fn undock(raw: u64, original_style: u32) -> Result<(), String> {
        unsafe { SetParent(to_hwnd(raw), std::ptr::null_mut()) };
        set_style(raw, original_style);
        let ok = unsafe {
            SetWindowPos(
                to_hwnd(raw),
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            )
        };
        if ok != 0 {
            Ok(())
        } else {
            Err("operation_failed".to_string())
        }
    }

    /// SetFocus only succeeds for windows on the calling thread's input queue;
    /// a DevTools window owned by msedgewebview2.exe may refuse, which is
    /// reported rather than hidden.
    pub fn focus(raw: u64) -> Result<(), String> {
        let hwnd = to_hwnd(raw);
        unsafe {
            SetForegroundWindow(GetAncestor(hwnd, GA_ROOT));
            SetLastError(0);
            let previous = SetFocus(hwnd);
            if previous.is_null() && GetLastError() != 0 {
                return Err("operation_failed".to_string());
            }
        }
        Ok(())
    }

    pub fn raise(raw: u64) -> Result<(), String> {
        place(
            raw,
            ScaledBounds {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
            },
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    }

    /// DestroyWindow cannot destroy another thread's window, so ask it to close.
    pub fn close(raw: u64) -> Result<(), String> {
        let ok = unsafe { PostMessageW(to_hwnd(raw), WM_CLOSE, 0, 0) };
        if ok != 0 {
            Ok(())
        } else {
            Err("operation_failed".to_string())
        }
    }
}
