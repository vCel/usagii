use super::{
    normalize_rect, AccessibilityPlatform, PixelContainer, PixelEdges, UiaActionKind, UiaActionRequest, UiaActionResult,
    UiaNode, UiaSnapshot, MAX_UIA_DEPTH, MAX_UIA_NODES,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use windows::core::{BSTR, Interface};
use windows::Win32::Foundation::{HWND, RECT, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId, UIA_CONTROLTYPE_ID,
    UIA_EditControlTypeId, UIA_HyperlinkControlTypeId, UIA_InvokePatternId,
    UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_SliderControlTypeId, UIA_SplitButtonControlTypeId, UIA_TabItemControlTypeId,
    UIA_TreeItemControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, IsWindow, IsWindowVisible,
};

#[derive(Debug, Clone)]
struct CachedNodeTarget {
    automation_id: Option<String>,
    name: String,
    control_type: String,
    index_in_walk: usize,
}

#[derive(Debug, Default)]
struct SnapshotCache {
    generation: u64,
    window_hwnd: isize,
    refs: HashMap<String, CachedNodeTarget>,
}

pub struct WindowsUiaPlatform {
    next_generation: AtomicU64,
    cache: Mutex<SnapshotCache>,
}

impl WindowsUiaPlatform {
    pub fn global() -> &'static Self {
        static INSTANCE: OnceLock<WindowsUiaPlatform> = OnceLock::new();
        INSTANCE.get_or_init(|| Self {
            next_generation: AtomicU64::new(1),
            cache: Mutex::new(SnapshotCache::default()),
        })
    }
}

fn ensure_com_initialized() -> Result<(), String> {
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
        Ok(())
    } else {
        Err(format!("uia_com_init_failed: 0x{:08x}", hr.0 as u32))
    }
}

fn create_uia() -> Result<IUIAutomation, String> {
    ensure_com_initialized()?;
    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
        .map_err(|err| format!("uia_create_instance_failed: {err}"))
}

fn control_type_info(ct: UIA_CONTROLTYPE_ID) -> (&'static str, bool) {
    if ct == UIA_ButtonControlTypeId {
        ("Button", true)
    } else if ct == UIA_EditControlTypeId {
        ("Edit", true)
    } else if ct == UIA_CheckBoxControlTypeId {
        ("CheckBox", true)
    } else if ct == UIA_RadioButtonControlTypeId {
        ("RadioButton", true)
    } else if ct == UIA_ComboBoxControlTypeId {
        ("ComboBox", true)
    } else if ct == UIA_MenuItemControlTypeId {
        ("MenuItem", true)
    } else if ct == UIA_TabItemControlTypeId {
        ("TabItem", true)
    } else if ct == UIA_HyperlinkControlTypeId {
        ("Hyperlink", true)
    } else if ct == UIA_ListItemControlTypeId {
        ("ListItem", true)
    } else if ct == UIA_TreeItemControlTypeId {
        ("TreeItem", true)
    } else if ct == UIA_SliderControlTypeId {
        ("Slider", true)
    } else if ct == UIA_SplitButtonControlTypeId {
        ("SplitButton", true)
    } else {
        ("Element", false)
    }
}

fn resolve_target_hwnd(window_id: Option<&str>) -> Result<HWND, String> {
    if let Some(raw) = window_id {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let parsed = if let Some(hex) = trimmed.strip_prefix("0x") {
                isize::from_str_radix(hex, 16)
            } else {
                trimmed.parse::<isize>()
            }
            .map_err(|_| format!("invalid_window_id: {trimmed}"))?;
            if parsed <= 0 {
                return Err(format!("invalid_window_id: {trimmed}"));
            }
            let hwnd = HWND(parsed as *mut core::ffi::c_void);
            if !unsafe { IsWindow(Some(hwnd)) }.as_bool()
                || !unsafe { IsWindowVisible(hwnd) }.as_bool()
            {
                return Err(format!("invalid_window_id: {trimmed} is not a visible window"));
            }
            return Ok(hwnd);
        }
    }
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return Err("no_foreground_window".to_string());
    }
    Ok(fg)
}

fn read_value_pattern(el: &IUIAutomationElement) -> Option<String> {
    let pattern_unk = unsafe { el.GetCurrentPattern(UIA_ValuePatternId) }.ok()?;
    let value_pat: IUIAutomationValuePattern = pattern_unk.cast().ok()?;
    let val = unsafe { value_pat.CurrentValue() }.ok()?;
    let s = val.to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

struct WalkContext<'a> {
    walker: &'a IUIAutomationTreeWalker,
    origin_x: f64,
    origin_y: f64,
    container_w: f64,
    container_h: f64,
    nodes: Vec<UiaNode>,
    refs: HashMap<String, CachedNodeTarget>,
    truncated: bool,
}

fn walk_element(ctx: &mut WalkContext<'_>, el: &IUIAutomationElement, depth: usize) {
    if ctx.nodes.len() >= MAX_UIA_NODES || depth > MAX_UIA_DEPTH {
        ctx.truncated = true;
        return;
    }

    let name = unsafe { el.CurrentName() }
        .map(|b| b.to_string())
        .unwrap_or_default();
    let automation_id = unsafe { el.CurrentAutomationId() }
        .ok()
        .map(|b| b.to_string())
        .filter(|s| !s.is_empty());
    let ct_id = unsafe { el.CurrentControlType() }.unwrap_or(UIA_CONTROLTYPE_ID(0));
    let (control_type, interactive) = control_type_info(ct_id);
    let value = read_value_pattern(el);
    let rect = unsafe { el.CurrentBoundingRectangle() }.unwrap_or(RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    });

    let index = ctx.nodes.len();
    let ref_id = format!("uia-{index}");
    ctx.refs.insert(
        ref_id.clone(),
        CachedNodeTarget {
            automation_id: automation_id.clone(),
            name: name.clone(),
            control_type: control_type.to_string(),
            index_in_walk: index,
        },
    );
    ctx.nodes.push(UiaNode {
        ref_id,
        name,
        control_type: control_type.to_string(),
        automation_id,
        value,
        depth,
        interactive,
        bounds: normalize_rect(
            PixelEdges {
                left: rect.left as f64,
                top: rect.top as f64,
                right: rect.right as f64,
                bottom: rect.bottom as f64,
            },
            PixelContainer {
                origin_x: ctx.origin_x,
                origin_y: ctx.origin_y,
                width: ctx.container_w,
                height: ctx.container_h,
            },
        ),
    });

    if depth == MAX_UIA_DEPTH {
        ctx.truncated = true;
        return;
    }

    let mut child = unsafe { ctx.walker.GetFirstChildElement(el) }.ok();
    while let Some(current) = child {
        if ctx.nodes.len() >= MAX_UIA_NODES {
            ctx.truncated = true;
            break;
        }
        walk_element(ctx, &current, depth + 1);
        child = unsafe { ctx.walker.GetNextSiblingElement(&current) }.ok();
    }
}

fn find_nth_element(
    walker: &IUIAutomationTreeWalker,
    root: &IUIAutomationElement,
    target: &CachedNodeTarget,
) -> Option<IUIAutomationElement> {
    let mut stack: Vec<(IUIAutomationElement, usize)> = vec![(root.clone(), 0)];
    let mut index = 0usize;
    while let Some((el, depth)) = stack.pop() {
        if index >= MAX_UIA_NODES {
            break;
        }
        let ct_id = unsafe { el.CurrentControlType() }.unwrap_or(UIA_CONTROLTYPE_ID(0));
        let (control_type, _) = control_type_info(ct_id);
        let name = unsafe { el.CurrentName() }
            .map(|b| b.to_string())
            .unwrap_or_default();
        let automation_id = unsafe { el.CurrentAutomationId() }
            .ok()
            .map(|b| b.to_string())
            .filter(|s| !s.is_empty());

        let matches_identity = index == target.index_in_walk
            && control_type == target.control_type
            && name == target.name
            && automation_id == target.automation_id;
        if matches_identity {
            return Some(el);
        }
        index += 1;

        if depth < MAX_UIA_DEPTH {
            let mut children = Vec::new();
            let mut child = unsafe { walker.GetFirstChildElement(&el) }.ok();
            while let Some(current) = child {
                children.push((current.clone(), depth + 1));
                child = unsafe { walker.GetNextSiblingElement(&current) }.ok();
            }
            for item in children.into_iter().rev() {
                stack.push(item);
            }
        }
    }
    None
}

impl AccessibilityPlatform for WindowsUiaPlatform {
    fn snapshot(&self, window_id: Option<&str>) -> Result<UiaSnapshot, String> {
        let hwnd = resolve_target_hwnd(window_id)?;
        let uia = create_uia()?;
        let root = unsafe { uia.ElementFromHandle(hwnd) }
            .map_err(|err| format!("uia_element_from_handle_failed: {err}"))?;
        let walker = unsafe { uia.ControlViewWalker() }
            .map_err(|err| format!("uia_control_walker_failed: {err}"))?;

        let mut win_rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut win_rect) }
            .map_err(|err| format!("uia_window_rect_failed: {err}"))?;
        let (origin_x, origin_y, container_w, container_h) = (
            win_rect.left as f64,
            win_rect.top as f64,
            (win_rect.right - win_rect.left) as f64,
            (win_rect.bottom - win_rect.top) as f64,
        );

        let window_title = unsafe { root.CurrentName() }
            .map(|b| b.to_string())
            .unwrap_or_default();

        let mut ctx = WalkContext {
            walker: &walker,
            origin_x,
            origin_y,
            container_w,
            container_h,
            nodes: Vec::new(),
            refs: HashMap::new(),
            truncated: false,
        };
        walk_element(&mut ctx, &root, 0);

        let generation = self.next_generation.fetch_add(1, Ordering::Relaxed);
        let hwnd_val = hwnd.0 as isize;
        if let Ok(mut guard) = self.cache.lock() {
            guard.generation = generation;
            guard.window_hwnd = hwnd_val;
            guard.refs = ctx.refs;
        }

        Ok(UiaSnapshot {
            generation,
            window_title,
            window_id: format!("0x{:x}", hwnd_val),
            truncated: ctx.truncated,
            nodes: ctx.nodes,
        })
    }

    fn invoke(&self, request: &UiaActionRequest) -> Result<UiaActionResult, String> {
        let (hwnd_val, target) = {
            let guard = self
                .cache
                .lock()
                .map_err(|_| "uia_cache_lock_poisoned".to_string())?;
            if guard.generation == 0 || request.generation != guard.generation {
                return Err(format!(
                    "stale_ref: generation {} does not match active {}",
                    request.generation, guard.generation
                ));
            }
            let target = guard
                .refs
                .get(&request.ref_id)
                .cloned()
                .ok_or_else(|| format!("stale_ref: unknown refId {}", request.ref_id))?;
            (guard.window_hwnd, target)
        };

        let hwnd = HWND(hwnd_val as *mut core::ffi::c_void);
        let uia = create_uia()?;
        let root = unsafe { uia.ElementFromHandle(hwnd) }
            .map_err(|err| format!("uia_element_from_handle_failed: {err}"))?;
        let walker = unsafe { uia.ControlViewWalker() }
            .map_err(|err| format!("uia_control_walker_failed: {err}"))?;

        let el = find_nth_element(&walker, &root, &target)
            .ok_or_else(|| format!("stale_ref: element {} is no longer present", request.ref_id))?;

        match request.action {
            UiaActionKind::Invoke => {
                let pat_unk = unsafe { el.GetCurrentPattern(UIA_InvokePatternId) }
                    .map_err(|err| format!("uia_invoke_pattern_unavailable: {err}"))?;
                let invoke_pat: IUIAutomationInvokePattern = pat_unk
                    .cast()
                    .map_err(|err| format!("uia_invoke_cast_failed: {err}"))?;
                unsafe { invoke_pat.Invoke() }
                    .map_err(|err| format!("uia_invoke_failed: {err}"))?;
            }
            UiaActionKind::SetValue => {
                let text = request.value.as_deref().unwrap_or_default();
                let pat_unk = unsafe { el.GetCurrentPattern(UIA_ValuePatternId) }
                    .map_err(|err| format!("uia_value_pattern_unavailable: {err}"))?;
                let value_pat: IUIAutomationValuePattern = pat_unk
                    .cast()
                    .map_err(|err| format!("uia_value_cast_failed: {err}"))?;
                unsafe { value_pat.SetValue(&BSTR::from(text)) }
                    .map_err(|err| format!("uia_set_value_failed: {err}"))?;
            }
            UiaActionKind::Focus => {
                unsafe { el.SetFocus() }.map_err(|err| format!("uia_focus_failed: {err}"))?;
            }
        }

        Ok(UiaActionResult {
            ok: true,
            route: "accessibility".to_string(),
            ref_id: Some(request.ref_id.clone()),
            detail: Some(format!("{:?}", request.action)),
        })
    }
}
