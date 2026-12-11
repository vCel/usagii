//! S11.3 — per-tab preview event DTOs and generation tagging (M11 R3/R13).
//!
//! Events are code-only: URLs are optional and set by the caller only when
//! already allowlisted; raw error strings and secrets never enter an event.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::Emitter;

/// Event kinds emitted for each preview tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewEventKind {
    Started,
    Committed,
    Completed,
    Failed,
    UrlChanged,
    TitleChanged,
    FaviconChanged,
    HistoryChanged,
    TabOpened,
    TabClosed,
    ProcessFailed,
}

/// Code-only event posted to the UI for one tab and navigation generation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PreviewEvent {
    pub tab_id: String,
    pub generation: u64,
    pub kind: PreviewEventKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_go_back: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_go_forward: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

impl PreviewEvent {
    pub fn started(tab_id: &str, generation: u64) -> Self {
        Self::new(tab_id, generation, PreviewEventKind::Started)
    }

    pub fn failed(tab_id: &str, generation: u64, code: &str) -> Self {
        let mut event = Self::new(tab_id, generation, PreviewEventKind::Failed);
        // Only fixed code strings are accepted here; never pass a raw error.
        event.error_code = Some(sanitize_code(code));
        event
    }

    pub fn new(tab_id: &str, generation: u64, kind: PreviewEventKind) -> Self {
        Self {
            tab_id: tab_id.to_string(),
            generation,
            kind,
            url: None,
            title: None,
            favicon_url: None,
            can_go_back: None,
            can_go_forward: None,
            error_code: None,
        }
    }

    /// Serialised form used by the preview-only event channel.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".to_string())
    }
}

fn sanitize_code(code: &str) -> String {
    const CODES: [&str; 8] = [
        "forbidden_target",
        "unauthorized_peer",
        "automation_blocked",
        "unknown_target",
        "invalid_url",
        "not_frozen",
        "operation_failed",
        "unsupported",
    ];
    CODES
        .iter()
        .find(|known| **known == code)
        .map(|s| s.to_string())
        .unwrap_or_else(|| "operation_failed".to_string())
}

static GENERATIONS: std::sync::OnceLock<Mutex<HashMap<String, u64>>> = std::sync::OnceLock::new();

fn generations() -> &'static Mutex<HashMap<String, u64>> {
    GENERATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Monotonic per-tab generation counter; independent across tabs.
pub fn next_generation(tab_id: &str) -> u64 {
    let mut map = generations().lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(tab_id.to_string()).or_insert(0);
    *entry += 1;
    *entry
}

const TAB_EVENT_TARGET: &str = "main";
const TAB_EVENT_CHANNEL: &str = "preview-tab-event";

/// Fields for a tab event. Callers must allowlist URLs before passing them in.
#[derive(Default)]
pub struct TabEventFields {
    pub navigation_generation: Option<u64>,
    pub url: Option<String>,
    pub title: Option<String>,
    pub favicon_url: Option<String>,
    pub can_go_back: Option<bool>,
    pub can_go_forward: Option<bool>,
    pub error_code: Option<String>,
    /// Serialised `PreviewTabSnapshot`, required by `TabOpened`.
    pub tab: Option<serde_json::Value>,
    pub opener_tab_id: Option<String>,
    pub failure_kind: Option<i32>,
}

/// Wire payload for the shell's strict per-kind event schema.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabEventPayload {
    tab_id: String,
    navigation_generation: u64,
    #[serde(flatten)]
    body: TabEventBody,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum TabEventBody {
    Started,
    Committed {
        url: String,
    },
    Completed,
    Failed {
        error_code: String,
    },
    UrlChanged {
        url: String,
    },
    TitleChanged {
        title: String,
    },
    FaviconChanged {
        favicon_url: Option<String>,
    },
    HistoryChanged {
        can_go_back: bool,
        can_go_forward: bool,
    },
    TabOpened {
        tab: serde_json::Value,
        #[serde(skip_serializing_if = "Option::is_none")]
        opener_tab_id: Option<String>,
    },
    TabClosed,
    ProcessFailed {
        failure_kind: i32,
    },
}

/// Delivery port for schema-valid tab events.
pub trait EventSink: Send + Sync {
    fn emit(
        &self,
        target: &'static str,
        channel: &'static str,
        payload: TabEventPayload,
    ) -> tauri::Result<()>;

    /// Delivers a relayed shortcut key. Defaults to dropping it so sinks that
    /// only care about tab events need not implement the relay.
    fn emit_key(
        &self,
        _target: &'static str,
        _channel: &'static str,
        _payload: KeyRelayPayload,
    ) -> tauri::Result<()> {
        Ok(())
    }
}

/// Event channel for shortcut keys relayed from a focused preview tab.
pub const KEY_RELAY_CHANNEL: &str = "preview-key-relay";

/// Injected into every preview tab. It posts only the R12 shortcut set
/// (Ctrl/Meta + T/W/L/R/F/Tab, Alt + Left/Right, F5, Escape) plus the layout
/// chords (Ctrl/Meta + B/I/\/`, outside editable page fields) to the host and
/// never ordinary typing; the Rust side re-checks the same set. This is the
/// template: inject it only through [`key_relay_script`], which fills in the
/// tab's relay token.
pub const KEY_RELAY_SCRIPT: &str = r#"(() => {
  if (window.top !== window) return;
  const host = window.chrome && window.chrome.webview;
  if (!host) return;
  const token = '__USAGII_RELAY_TOKEN__';
  // Bound before any page script runs so a page that later replaces
  // postMessage never sees the token.
  const post = host.postMessage.bind(host);
  const primaryKeys = ['t', 'w', 'l', 'r', 'f', 'tab'];
  const historyKeys = ['ArrowLeft', 'ArrowRight'];
  const layoutKeys = ['b', 'i', '\\', '`'];
  const isEditable = (target) => {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };
  const isShortcut = (event) => {
    if (event.isComposing) return false;
    const key = String(event.key);
    if (key === 'F5' || key === 'Escape') return true;
    const primary = event.ctrlKey || event.metaKey;
    if (historyKeys.includes(key)) return event.altKey && !primary;
    if (primary && layoutKeys.includes(key.toLowerCase())) {
      return !event.shiftKey && !event.altKey && !isEditable(event.target);
    }
    return primary && primaryKeys.includes(key.toLowerCase());
  };
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted || !isShortcut(event)) return;
    if (event.key !== 'Escape') event.preventDefault();
    post({
      token,
      key: String(event.key),
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      isComposing: false,
    });
  }, true);
})();"#;

const RELAY_PRIMARY_KEYS: [&str; 6] = ["t", "w", "l", "r", "f", "tab"];
// Layout toggles never take Shift or Alt: Ctrl+Shift+I stays the page's devtools chord.
const RELAY_LAYOUT_KEYS: [&str; 4] = ["b", "i", "\\", "`"];
const MAX_RELAY_KEY_CHARS: usize = 32;

/// The only fields a relayed key may carry across the boundary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeyRelayPayload {
    pub key: String,
    pub ctrl_key: bool,
    pub shift_key: bool,
    pub alt_key: bool,
    pub meta_key: bool,
    pub is_composing: bool,
}

/// True only for the R12 browser shortcut set and the layout chords; character
/// keys never pass.
pub fn is_relayed_shortcut(payload: &KeyRelayPayload) -> bool {
    if payload.is_composing {
        return false;
    }
    let primary = payload.ctrl_key || payload.meta_key;
    match payload.key.as_str() {
        "F5" | "Escape" => true,
        "ArrowLeft" | "ArrowRight" => payload.alt_key && !primary,
        key if RELAY_LAYOUT_KEYS.contains(&key.to_ascii_lowercase().as_str()) => {
            primary && !payload.shift_key && !payload.alt_key
        }
        key => primary && RELAY_PRIMARY_KEYS.contains(&key.to_ascii_lowercase().as_str()),
    }
}

const RELAY_TOKEN_PLACEHOLDER: &str = "__USAGII_RELAY_TOKEN__";
const RELAY_TOKEN_HEX_CHARS: usize = 64;

/// The page-posted wire shape: the payload plus the tab's relay token, which is
/// checked and stripped before anything leaves this module.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct KeyRelayMessage {
    token: String,
    key: String,
    ctrl_key: bool,
    shift_key: bool,
    alt_key: bool,
    meta_key: bool,
    is_composing: bool,
}

/// Per-tab relay tokens. `pending` belongs to a started navigation whose new
/// document has not committed yet; the old document keeps `active` until then.
#[derive(Default)]
struct RelayTokens {
    active: String,
    pending: Option<(u64, String)>,
}

static RELAY_TOKENS: std::sync::OnceLock<Mutex<HashMap<String, RelayTokens>>> =
    std::sync::OnceLock::new();

fn relay_tokens() -> std::sync::MutexGuard<'static, HashMap<String, RelayTokens>> {
    RELAY_TOKENS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 256 bits from the OS CSPRNG (UuidCreate v4 GUIDs on Windows) XORed with a
/// SipHash PRF keyed by std's per-process OS-random `RandomState`, so the token
/// stays unguessable even where one source is unavailable. Never derived from
/// the label.
fn fresh_relay_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let mut words = [0u64; 4];
    for (index, word) in words.iter_mut().enumerate() {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(seq);
        hasher.write_usize(index);
        *word = hasher.finish();
    }
    #[cfg(windows)]
    for pair in words.chunks_mut(2) {
        if let Ok(guid) = windows_core::GUID::new() {
            let bits = guid.to_u128();
            pair[0] ^= (bits >> 64) as u64;
            pair[1] ^= bits as u64;
        }
    }
    words.iter().map(|word| format!("{word:016x}")).collect()
}

/// Mints a fresh relay token for a newly created preview tab, replacing any
/// token a previous tab with the same label held. `None` for non-preview labels.
pub fn mint_relay_token(label: &str) -> Option<String> {
    if !crate::preview_tabs::is_preview_tab_label(label) {
        return None;
    }
    let token = fresh_relay_token();
    relay_tokens().insert(
        label.to_string(),
        RelayTokens {
            active: token.clone(),
            pending: None,
        },
    );
    Some(token)
}

/// Mints the token for the document a started top-level navigation will
/// create. Returns `None` when there is nothing new to inject: a non-preview
/// or unknown tab, or a redirect of a navigation that already has its token.
pub fn begin_relay_navigation(label: &str, navigation_id: u64) -> Option<String> {
    if !crate::preview_tabs::is_preview_tab_label(label) {
        return None;
    }
    let mut tokens = relay_tokens();
    let entry = tokens.get_mut(label)?;
    if matches!(&entry.pending, Some((id, _)) if *id == navigation_id) {
        return None;
    }
    let token = fresh_relay_token();
    entry.pending = Some((navigation_id, token.clone()));
    Some(token)
}

/// The navigation's new document has started loading: its token becomes the
/// only one accepted and the previous document's token is dead.
pub fn commit_relay_navigation(label: &str, navigation_id: u64) {
    let mut tokens = relay_tokens();
    let Some(entry) = tokens.get_mut(label) else {
        return;
    };
    if matches!(&entry.pending, Some((id, _)) if *id == navigation_id) {
        if let Some((_, token)) = entry.pending.take() {
            entry.active = token;
        }
    }
}

/// Drops a closed tab's tokens.
pub fn forget_relay_token(label: &str) {
    relay_tokens().remove(label);
}

/// The relay script with `token` filled in. Only a well-formed token is
/// embedded; anything else yields an empty token the host never accepts.
pub fn key_relay_script(token: &str) -> String {
    let safe = token.len() == RELAY_TOKEN_HEX_CHARS && token.bytes().all(|b| b.is_ascii_hexdigit());
    KEY_RELAY_SCRIPT.replace(RELAY_TOKEN_PLACEHOLDER, if safe { token } else { "" })
}

fn tokens_match(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

fn relay_token_accepted(label: &str, token: &str) -> bool {
    if token.len() != RELAY_TOKEN_HEX_CHARS {
        return false;
    }
    let tokens = relay_tokens();
    let Some(entry) = tokens.get(label) else {
        return false;
    };
    let active = tokens_match(&entry.active, token);
    let pending = entry
        .pending
        .as_ref()
        .is_some_and(|(_, pending)| tokens_match(pending, token));
    active | pending
}

/// Validates a web message from a preview tab and relays it to the shell as an
/// event. It never injects input into `main`; non-preview sources, malformed
/// messages, a missing or wrong relay token and non-shortcut keys are dropped.
/// The token never leaves this function.
pub fn relay_key(state: &TabEventState, source_label: &str, message: &str) -> bool {
    if !crate::preview_tabs::is_preview_tab_label(source_label) {
        return false;
    }
    let Ok(message) = serde_json::from_str::<KeyRelayMessage>(message) else {
        return false;
    };
    if !relay_token_accepted(source_label, &message.token) {
        return false;
    }
    let payload = KeyRelayPayload {
        key: message.key,
        ctrl_key: message.ctrl_key,
        shift_key: message.shift_key,
        alt_key: message.alt_key,
        meta_key: message.meta_key,
        is_composing: message.is_composing,
    };
    if payload.key.is_empty()
        || payload.key.len() > MAX_RELAY_KEY_CHARS
        || !is_relayed_shortcut(&payload)
    {
        return false;
    }
    state
        .sink
        .emit_key(TAB_EVENT_TARGET, KEY_RELAY_CHANNEL, payload)
        .is_ok()
}

/// Managed delivery state for tab callbacks.
pub struct TabEventState {
    sink: Arc<dyn EventSink>,
}

impl TabEventState {
    pub fn new(sink: Arc<dyn EventSink>) -> Self {
        Self { sink }
    }
}

/// Delivers a tab event to the shell webview through Tauri.
pub struct TauriEventSink<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> TauriEventSink<R> {
    pub fn new(app: tauri::AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: tauri::Runtime> EventSink for TauriEventSink<R> {
    fn emit(
        &self,
        target: &'static str,
        channel: &'static str,
        payload: TabEventPayload,
    ) -> tauri::Result<()> {
        self.app.emit_to(target, channel, payload)
    }

    fn emit_key(
        &self,
        target: &'static str,
        channel: &'static str,
        payload: KeyRelayPayload,
    ) -> tauri::Result<()> {
        self.app.emit_to(target, channel, payload)
    }
}

/// Target, channel and payload recorded by the test sink.
pub type RecordedTabEvent = (&'static str, &'static str, TabEventPayload);

/// Target, channel and payload of a relayed key recorded by the test sink.
pub type RecordedKeyRelay = (&'static str, &'static str, KeyRelayPayload);

/// In-memory delivery record for testing tab callbacks without a webview.
#[derive(Default)]
pub struct RecordingEventSink {
    emissions: Mutex<Vec<RecordedTabEvent>>,
    key_emissions: Mutex<Vec<RecordedKeyRelay>>,
}

impl RecordingEventSink {
    pub fn emissions(&self) -> Vec<RecordedTabEvent> {
        self.emissions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn key_emissions(&self) -> Vec<RecordedKeyRelay> {
        self.key_emissions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

impl EventSink for RecordingEventSink {
    fn emit(
        &self,
        target: &'static str,
        channel: &'static str,
        payload: TabEventPayload,
    ) -> tauri::Result<()> {
        self.emissions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((target, channel, payload));
        Ok(())
    }

    fn emit_key(
        &self,
        target: &'static str,
        channel: &'static str,
        payload: KeyRelayPayload,
    ) -> tauri::Result<()> {
        self.key_emissions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push((target, channel, payload));
        Ok(())
    }
}

/// Returns the emitted generation, or `None` for invalid fields or failed delivery.
/// A start without an explicit generation allocates one; later callbacks can
/// pass that token so the UI can discard events from superseded navigations.
pub fn emit_tab_event(
    state: &TabEventState,
    tab_id: &str,
    kind: PreviewEventKind,
    fields: TabEventFields,
) -> Option<u64> {
    let suffix = tab_id.strip_prefix("preview-")?;
    if suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let body = match kind {
        PreviewEventKind::Started => TabEventBody::Started,
        PreviewEventKind::Committed => TabEventBody::Committed { url: fields.url? },
        PreviewEventKind::Completed => TabEventBody::Completed,
        PreviewEventKind::Failed => TabEventBody::Failed {
            error_code: sanitize_code(fields.error_code.as_deref().unwrap_or("operation_failed")),
        },
        PreviewEventKind::UrlChanged => TabEventBody::UrlChanged { url: fields.url? },
        PreviewEventKind::TitleChanged => TabEventBody::TitleChanged {
            title: fields.title?,
        },
        PreviewEventKind::FaviconChanged => TabEventBody::FaviconChanged {
            favicon_url: fields.favicon_url,
        },
        PreviewEventKind::HistoryChanged => TabEventBody::HistoryChanged {
            can_go_back: fields.can_go_back?,
            can_go_forward: fields.can_go_forward?,
        },
        PreviewEventKind::TabOpened => TabEventBody::TabOpened {
            tab: fields.tab?,
            opener_tab_id: fields
                .opener_tab_id
                .filter(|id| crate::preview_tabs::is_preview_tab_label(id)),
        },
        PreviewEventKind::TabClosed => TabEventBody::TabClosed,
        PreviewEventKind::ProcessFailed => TabEventBody::ProcessFailed {
            failure_kind: fields.failure_kind.unwrap_or(-1),
        },
    };
    let navigation_generation = fields.navigation_generation.unwrap_or_else(|| {
        if kind == PreviewEventKind::Started {
            next_generation(tab_id)
        } else {
            generations()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(tab_id)
                .copied()
                .unwrap_or(0)
        }
    });
    let payload = TabEventPayload {
        tab_id: tab_id.to_string(),
        navigation_generation,
        body,
    };
    state
        .sink
        .emit(TAB_EVENT_TARGET, TAB_EVENT_CHANNEL, payload)
        .ok()?;
    Some(navigation_generation)
}

/// Per-tab event bridge. Callbacks on WebView2's UI thread marshal code-only
/// events into this channel; the shell drains them on the app side. No raw
/// error string, secret or capability crosses the boundary.
pub struct PreviewEventBridge {
    tx: tokio::sync::mpsc::UnboundedSender<PreviewEvent>,
    rx: Mutex<Option<tokio::sync::mpsc::UnboundedReceiver<PreviewEvent>>>,
}

impl PreviewEventBridge {
    pub fn new() -> Self {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        Self {
            tx,
            rx: Mutex::new(Some(rx)),
        }
    }

    /// Emits a fully built event; silently drops it if the receiver is gone.
    pub fn emit(&self, event: PreviewEvent) {
        let _ = self.tx.send(event);
    }

    /// Emits a simple kind for a tab/generation with no payload fields.
    pub fn emit_kind(&self, tab_id: &str, generation: u64, kind: PreviewEventKind) {
        self.emit(PreviewEvent::new(tab_id, generation, kind));
    }

    /// Emits a title-change event (title is display text, never a secret).
    pub fn emit_title(&self, tab_id: &str, generation: u64, title: &str) {
        let mut event = PreviewEvent::new(tab_id, generation, PreviewEventKind::TitleChanged);
        event.title = Some(title.to_string());
        self.emit(event);
    }

    /// Emits a can-go state change after a navigation or history event.
    pub fn emit_history(&self, tab_id: &str, generation: u64, back: bool, forward: bool) {
        let mut event = PreviewEvent::new(tab_id, generation, PreviewEventKind::HistoryChanged);
        event.can_go_back = Some(back);
        event.can_go_forward = Some(forward);
        self.emit(event);
    }

    /// Drains pending events, dropping those from superseded navigations.
    pub fn drain_fresh(&self, tab_id: &str, generation: u64) -> Vec<PreviewEvent> {
        let mut guard = match self.rx.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let Some(rx) = guard.as_mut() else {
            return Vec::new();
        };
        let mut batch = Vec::new();
        while let Ok(event) = rx.try_recv() {
            batch.push(event);
        }
        filter_stale_generation(&batch, tab_id, generation)
    }
}

impl Default for PreviewEventBridge {
    fn default() -> Self {
        Self::new()
    }
}

/// Drops events from superseded navigations for the given tab.
pub fn filter_stale_generation(
    events: &[PreviewEvent],
    tab_id: &str,
    current_generation: u64,
) -> Vec<PreviewEvent> {
    events
        .iter()
        .filter(|e| e.tab_id == tab_id && e.generation == current_generation)
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_code_never_echoes_unknown_input() {
        assert_eq!(sanitize_code("C:\\Users\\secret"), "operation_failed");
        assert_eq!(sanitize_code("forbidden_target"), "forbidden_target");
    }

    #[test]
    fn bridge_drains_only_fresh_events_for_the_active_tab() {
        let bridge = PreviewEventBridge::new();
        bridge.emit_kind("preview-0", 1, PreviewEventKind::Started);
        bridge.emit_kind("preview-0", 2, PreviewEventKind::Committed);
        bridge.emit_kind("preview-1", 1, PreviewEventKind::Started);
        bridge.emit_history("preview-0", 2, true, false);
        let fresh = bridge.drain_fresh("preview-0", 2);
        assert_eq!(fresh.len(), 2);
        assert!(fresh
            .iter()
            .all(|e| e.generation == 2 && e.tab_id == "preview-0"));
        assert_eq!(fresh[1].can_go_back, Some(true));
        assert!(bridge.drain_fresh("preview-0", 2).is_empty());
    }
}
