//! Global abort hotkey registration and conflict detection (R11).

use std::collections::HashSet;
use std::fmt;

/// Default OS-level emergency abort binding, independent of WebView focus.
/// Not `Ctrl+Shift+Escape`: Windows reserves it for Task Manager, so registration always conflicted.
pub const DEFAULT_ABORT_SHORTCUT: &str = "CommandOrControl+Alt+Escape";

/// Validated v1 wire frame dispatched to the engine when the abort hotkey fires.
pub const ABORT_ALL_FRAME: &str = r#"{"v":1,"id":"hotkey-abort","type":"abort.all","payload":{}}"#;

/// Errors when registering a global abort shortcut.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HotkeyError {
    AlreadyRegistered(String),
    RegisterFailed(String),
}

impl fmt::Display for HotkeyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AlreadyRegistered(s) => write!(f, "global shortcut already registered: {s}"),
            Self::RegisterFailed(s) => write!(f, "failed to register global shortcut: {s}"),
        }
    }
}

impl std::error::Error for HotkeyError {}

/// Tracks claimed shortcuts to detect local conflicts cleanly.
#[derive(Debug, Default)]
pub struct ShortcutRegistry {
    claimed: HashSet<String>,
}

impl ShortcutRegistry {
    /// Claims a shortcut string, returning `AlreadyRegistered` if already claimed.
    pub fn claim(&mut self, shortcut: &str) -> Result<(), HotkeyError> {
        let key = shortcut.trim().to_ascii_lowercase();
        if !self.claimed.insert(key) {
            return Err(HotkeyError::AlreadyRegistered(shortcut.to_string()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_abort_shortcut_is_non_empty_and_payload_is_valid_v1() {
        assert!(!DEFAULT_ABORT_SHORTCUT.is_empty());
        let env = crate::protocol::parse_envelope(ABORT_ALL_FRAME)
            .expect("ABORT_ALL_FRAME must pass R4 validation");
        assert_eq!(env.kind, "abort.all");
    }

    #[test]
    fn conflict_tracker_detects_duplicate_registration() {
        let mut tracker = ShortcutRegistry::default();
        tracker
            .claim(DEFAULT_ABORT_SHORTCUT)
            .expect("first claim succeeds");
        let err = tracker
            .claim(DEFAULT_ABORT_SHORTCUT)
            .expect_err("duplicate claim must fail");
        assert!(matches!(err, HotkeyError::AlreadyRegistered(_)));
    }
}
