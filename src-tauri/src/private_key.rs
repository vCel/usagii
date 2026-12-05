//! Typed native private-key broker port (S2.19).
//!
//! This module intentionally declares only the port types and a fixed
//! `unavailable` stub. A real invoke is registered in the Green step, never in
//! this Red step. No credential bytes are logged or returned in diagnostics.

/// Stable, code-only failure codes. Never carries prompts, keys or paths.
pub type BrokerCode = &'static str;

pub const UNAVAILABLE: BrokerCode = "unavailable";
pub const WRONG_PEER: BrokerCode = "wrong_peer";
pub const ALREADY_INSTALLED: BrokerCode = "already_installed";
pub const CANCELLED: BrokerCode = "cancelled";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitOutcome {
    Accepted,
    Rejected(BrokerCode),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerIdentity {
    pub pid: u32,
    pub sid: String,
    pub session_id: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptField {
    pub key: &'static str,
    pub placeholder: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptCatalog {
    pub locale: &'static str,
    pub fields: &'static [PromptField],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusResult {
    pub accepted: bool,
    pub code: BrokerCode,
}

/// Injectable OS prompt boundary; the test harness supplies a fake, no WebView.
pub trait PromptPort {
    /// Returns `None` on cancel, `Some(secret)` on submit. Never called for preview.
    fn prompt_secret(&self, catalog: &PromptCatalog) -> Option<String>;
    fn clear(&self);
}

/// Injectable private-pipe boundary; the test harness points it at a child
/// process running the actual TypeScript restricted receiver.
pub trait PipePort {
    fn connect_private(&self, peer: &PeerIdentity) -> Result<(), BrokerCode>;
    fn submit_frame(&self, frame: &[u8]) -> Result<StatusResult, BrokerCode>;
}

/// Deliberately unavailable broker: no prompt, no pipe, no receiver contact.
pub struct UnavailableBroker;

impl UnavailableBroker {
    pub fn submit(&self, _peer: &PeerIdentity, _catalog: &PromptCatalog) -> SubmitOutcome {
        SubmitOutcome::Rejected(UNAVAILABLE)
    }

    /// Red-evidence probe: the stub never reaches the credential receiver.
    pub fn receiver_reached(&self) -> bool {
        false
    }

    pub fn prompt_calls(&self) -> usize {
        0
    }

    pub fn status(&self) -> StatusResult {
        StatusResult {
            accepted: false,
            code: UNAVAILABLE,
        }
    }
}

/// English fallback plus the four native prompt catalogs. Empty fields or
/// placeholders are a defect in the Green implementation.
macro_rules! catalog {
    ($locale:expr, $title:expr, $message:expr, $submit:expr, $cancel:expr) => {
        PromptCatalog {
            locale: $locale,
            fields: &[
                PromptField {
                    key: "title",
                    placeholder: $title,
                },
                PromptField {
                    key: "message",
                    placeholder: $message,
                },
                PromptField {
                    key: "submit",
                    placeholder: $submit,
                },
                PromptField {
                    key: "cancel",
                    placeholder: $cancel,
                },
            ],
        }
    };
}

pub const CATALOG_EN: PromptCatalog = catalog!(
    "en",
    "OpenRouter key",
    "Paste your direct key",
    "Submit",
    "Cancel"
);
pub const CATALOG_ZH_HANS: PromptCatalog = catalog!(
    "zh-Hans",
    "OpenRouter 密钥",
    "粘贴你的直接密钥",
    "提交",
    "取消"
);
pub const CATALOG_ZH_HANT: PromptCatalog = catalog!(
    "zh-Hant",
    "OpenRouter 金鑰",
    "貼上你的直接金鑰",
    "提交",
    "取消"
);
pub const CATALOG_JA: PromptCatalog = catalog!(
    "ja",
    "OpenRouter キー",
    "直接キーを貼り付け",
    "送信",
    "キャンセル"
);

/// English fallback first; exactly the four shipping locales share one typed shape.
pub const CATALOGS: &[PromptCatalog] = &[CATALOG_EN, CATALOG_ZH_HANS, CATALOG_ZH_HANT, CATALOG_JA];

/// Selects a catalog by locale, falling back to English.
pub fn catalog_for(locale: &str) -> &'static PromptCatalog {
    CATALOGS
        .iter()
        .find(|c| c.locale == locale)
        .unwrap_or(&CATALOG_EN)
}

/// Typed broker backed by an injected prompt and pipe port. One submission per
/// broker; no copy of the secret is retained after submit returns.
pub struct NativeKeyBroker<P: PromptPort, C: PipePort> {
    prompt: P,
    pipe: C,
    expected_peer: PeerIdentity,
    used: std::sync::Mutex<bool>,
}

impl<P: PromptPort, C: PipePort> NativeKeyBroker<P, C> {
    pub fn new(prompt: P, pipe: C, expected_peer: PeerIdentity) -> Self {
        Self {
            prompt,
            pipe,
            expected_peer,
            used: std::sync::Mutex::new(false),
        }
    }

    pub fn submit(&self, peer: &PeerIdentity, catalog: &PromptCatalog) -> SubmitOutcome {
        if peer.pid != self.expected_peer.pid
            || peer.sid != self.expected_peer.sid
            || peer.session_id != self.expected_peer.session_id
        {
            return SubmitOutcome::Rejected(WRONG_PEER);
        }
        let mut used = self.used.lock().expect("broker lock");
        if *used {
            return SubmitOutcome::Rejected(ALREADY_INSTALLED);
        }
        if self.pipe.connect_private(peer).is_err() {
            return SubmitOutcome::Rejected(UNAVAILABLE);
        }
        let secret = match self.prompt.prompt_secret(catalog) {
            Some(value) => value,
            None => return SubmitOutcome::Rejected(CANCELLED),
        };
        let mut bytes = secret.into_bytes();
        let frame = encode_private_frame(&bytes);
        for byte in bytes.iter_mut() {
            *byte = 0;
        }
        let status = match self.pipe.submit_frame(&frame) {
            Ok(status) => status,
            Err(code) => return SubmitOutcome::Rejected(code),
        };
        *used = true;
        self.prompt.clear();
        if status.accepted {
            SubmitOutcome::Accepted
        } else {
            SubmitOutcome::Rejected(status.code)
        }
    }
}

fn encode_private_frame(body: &[u8]) -> Vec<u8> {
    let len = body.len() as u16;
    let mut frame = Vec::with_capacity(3 + body.len());
    frame.push(1);
    frame.push((len & 0xff) as u8);
    frame.push((len >> 8) as u8);
    frame.extend_from_slice(body);
    frame
}
