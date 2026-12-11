//! Authenticated local CDP broker for the isolated `"preview"` WebView2 target (R1–R3, AC1).
//!
//! Loopback alone is never authority: every attach and CDP request must verify peer localness,
//! Windows SID, session ID, process PID, attach nonce, and isolated target handle before any call
//! reaches `ICoreWebView2::CallDevToolsProtocolMethod`. Only one active automation attachment is
//! permitted at a time; a second attach attempt fails closed with `already_attached`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

pub use crate::preview::{
    assert_all_capabilities_exclude_preview, evaluate_isolation_verdict, is_allowed_preview_url,
    production_preview_browser_args, validate_preview_data_directory, IsolationProof,
    IsolationVerdict, PREVIEW_WINDOW_LABEL,
};

/// Wire version shared with `packages/shared/fixtures/preview-broker-v1.json`.
pub const PREVIEW_BROKER_VERSION: i64 = 1;

/// All v1 preview broker message types.
pub const PREVIEW_BROKER_MESSAGE_TYPES: [&str; 7] = [
    "broker.attach",
    "broker.attach.ack",
    "broker.detach",
    "broker.cdp.call",
    "broker.cdp.result",
    "broker.cdp.event",
    "broker.error",
];

const MAX_ID_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrokerErrorCode {
    AutomationBlocked,
    AlreadyAttached,
    UnauthorizedPeer,
    ForbiddenTarget,
    UnknownTarget,
    InvalidMethod,
    CdpFailed,
    Malformed,
    UnsupportedVersion,
    Disconnected,
}

impl BrokerErrorCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::AutomationBlocked => "automation_blocked",
            Self::AlreadyAttached => "already_attached",
            Self::UnauthorizedPeer => "unauthorized_peer",
            Self::ForbiddenTarget => "forbidden_target",
            Self::UnknownTarget => "unknown_target",
            Self::InvalidMethod => "invalid_method",
            Self::CdpFailed => "cdp_failed",
            Self::Malformed => "malformed",
            Self::UnsupportedVersion => "unsupported_version",
            Self::Disconnected => "disconnected",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerError {
    pub code: BrokerErrorCode,
    pub message: String,
}

impl BrokerError {
    fn new(code: BrokerErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for BrokerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for BrokerError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerPeer {
    pub local: bool,
    pub pid: u32,
    pub sid: String,
    pub session_id: u32,
}

pub trait PeerVerifier: Send + Sync {
    fn verify_peer(&self, peer: &BrokerPeer) -> Result<(), BrokerError>;
}

pub trait CdpTransportBackend: Send + Sync {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError>;
}

#[cfg(windows)]
impl CdpTransportBackend for crate::preview::WebView2CdpBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.call_devtools_protocol_method(method, params_json)
            .map_err(|msg| BrokerError::new(BrokerErrorCode::CdpFailed, msg))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawBrokerEnvelope {
    v: i64,
    id: String,
    #[serde(rename = "type")]
    kind: String,
    payload: Value,
}

#[derive(Debug, Clone)]
pub struct ParsedBrokerFrame {
    pub v: i64,
    pub id: String,
    pub kind: String,
    pub payload: Value,
}

/// Parses and validates a preview broker v1 envelope without echoing payload keys or values.
pub fn parse_broker_frame(raw: &str) -> Result<ParsedBrokerFrame, BrokerError> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|_| BrokerError::new(BrokerErrorCode::Malformed, "invalid broker frame JSON"))?;
    let Some(obj) = value.as_object() else {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame must be a JSON object",
        ));
    };
    match obj.get("v").and_then(Value::as_i64) {
        Some(v) if v != PREVIEW_BROKER_VERSION => {
            return Err(BrokerError::new(
                BrokerErrorCode::UnsupportedVersion,
                format!("unsupported preview broker version {v}"),
            ));
        }
        Some(_) => {}
        None => {
            return Err(BrokerError::new(
                BrokerErrorCode::Malformed,
                "broker frame missing integer v",
            ));
        }
    }
    let env: RawBrokerEnvelope = serde_json::from_value(value).map_err(|_| {
        BrokerError::new(
            BrokerErrorCode::Malformed,
            "malformed preview broker envelope",
        )
    })?;
    if env.id.is_empty() || env.id.chars().count() > MAX_ID_CHARS {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame id must be 1 to 64 characters",
        ));
    }
    if !PREVIEW_BROKER_MESSAGE_TYPES.contains(&env.kind.as_str()) {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "unknown preview broker frame type",
        ));
    }
    if !env.payload.is_object() {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame payload must be an object",
        ));
    }
    Ok(ParsedBrokerFrame {
        v: env.v,
        id: env.id,
        kind: env.kind,
        payload: env.payload,
    })
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_valid_cdp_method(method: &str) -> bool {
    let Some((domain, name)) = method.split_once('.') else {
        return false;
    };
    !domain.is_empty()
        && !name.is_empty()
        && !name.contains('.')
        && domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn is_forbidden_target_id(target_id: &str) -> bool {
    target_id.eq_ignore_ascii_case("main") || target_id.starts_with("main-")
}

#[derive(Debug, Clone)]
struct ActiveSession {
    session_handle: String,
    peer: BrokerPeer,
}

/// Authenticated single-owner broker guarding CDP access to the isolated `"preview"` target.
pub struct PreviewCdpBroker<V: PeerVerifier, B: CdpTransportBackend> {
    verifier: V,
    backend: B,
    target_id: String,
    expected_nonce: String,
    isolation_proof: IsolationProof,
    active_session: Mutex<Option<ActiveSession>>,
}

impl<V: PeerVerifier, B: CdpTransportBackend> PreviewCdpBroker<V, B> {
    pub fn new(
        verifier: V,
        backend: B,
        target_id: String,
        expected_nonce: String,
        isolation_proof: IsolationProof,
    ) -> Self {
        Self {
            verifier,
            backend,
            target_id,
            expected_nonce,
            isolation_proof,
            active_session: Mutex::new(None),
        }
    }

    /// Returns true when an automation peer is currently attached to `target_id`.
    pub fn is_target_attached(&self, target_id: &str) -> bool {
        if target_id != self.target_id {
            return false;
        }
        self.active_session
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    fn ensure_isolation_proven(&self) -> Result<(), BrokerError> {
        match evaluate_isolation_verdict(&self.isolation_proof) {
            IsolationVerdict::Proven => Ok(()),
            IsolationVerdict::Blocked(reasons) => Err(BrokerError::new(
                BrokerErrorCode::AutomationBlocked,
                format!("preview automation blocked: {}", reasons.join(", ")),
            )),
        }
    }

    fn validate_target_id(&self, target_id: &str) -> Result<(), BrokerError> {
        if is_forbidden_target_id(target_id) {
            return Err(BrokerError::new(
                BrokerErrorCode::ForbiddenTarget,
                "cannot target trusted shell window",
            ));
        }
        if target_id != self.target_id {
            return Err(BrokerError::new(
                BrokerErrorCode::UnknownTarget,
                "unknown preview target handle",
            ));
        }
        Ok(())
    }

    /// Attaches one authenticated client session exclusively; rejects a second simultaneous attachment.
    pub fn attach(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        attach_nonce: &str,
    ) -> Result<(), BrokerError> {
        self.ensure_isolation_proven()?;
        self.verifier.verify_peer(peer)?;
        if attach_nonce.is_empty() || !constant_time_eq(attach_nonce, &self.expected_nonce) {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "invalid preview attach nonce",
            ));
        }
        self.validate_target_id(target_id)?;
        if session_handle.is_empty() || session_handle.len() > 64 {
            return Err(BrokerError::new(
                BrokerErrorCode::Malformed,
                "invalid session handle",
            ));
        }

        let mut guard = self
            .active_session
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        if guard.is_some() {
            return Err(BrokerError::new(
                BrokerErrorCode::AlreadyAttached,
                "preview target already has an active automation session",
            ));
        }
        *guard = Some(ActiveSession {
            session_handle: session_handle.to_string(),
            peer: peer.clone(),
        });
        Ok(())
    }

    /// Executes a filtered CDP method on the isolated target after verifying peer, handle and session.
    pub fn call_cdp(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        method: &str,
        params_json: &str,
    ) -> Result<String, BrokerError> {
        self.ensure_isolation_proven()?;
        self.verifier.verify_peer(peer)?;
        self.validate_target_id(target_id)?;

        {
            let guard = self.active_session.lock().map_err(|_| {
                BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned")
            })?;
            let Some(active) = guard.as_ref() else {
                return Err(BrokerError::new(
                    BrokerErrorCode::Disconnected,
                    "no active preview attachment",
                ));
            };
            if active.session_handle != session_handle || &active.peer != peer {
                return Err(BrokerError::new(
                    BrokerErrorCode::UnauthorizedPeer,
                    "session handle does not match attached peer",
                ));
            }
        }

        if !is_valid_cdp_method(method) {
            return Err(BrokerError::new(
                BrokerErrorCode::InvalidMethod,
                "invalid CDP method name",
            ));
        }
        let params: Value = serde_json::from_str(params_json).map_err(|_| {
            BrokerError::new(BrokerErrorCode::Malformed, "CDP paramsJson must be JSON")
        })?;
        self.guard_cdp_request(method, &params)?;

        let result_json = self.backend.call_method(method, params_json)?;
        if method == "Target.getTargets" {
            return self.filter_target_list(&result_json);
        }
        Ok(result_json)
    }

    fn guard_cdp_request(&self, method: &str, params: &Value) -> Result<(), BrokerError> {
        if matches!(
            method,
            "Page.navigate" | "Target.createTarget" | "Target.attachToTarget"
        ) {
            if let Some(url) = params.get("url").and_then(Value::as_str) {
                if !is_allowed_preview_url(url) {
                    return Err(BrokerError::new(
                        BrokerErrorCode::ForbiddenTarget,
                        "forbidden preview navigation URL",
                    ));
                }
            }
            if let Some(target) = params.get("targetId").and_then(Value::as_str) {
                if is_forbidden_target_id(target) || target != self.target_id {
                    return Err(BrokerError::new(
                        BrokerErrorCode::ForbiddenTarget,
                        "forbidden CDP target handle",
                    ));
                }
            }
        }
        Ok(())
    }

    fn filter_target_list(&self, raw_json: &str) -> Result<String, BrokerError> {
        let Ok(mut val) = serde_json::from_str::<Value>(raw_json) else {
            return Ok(raw_json.to_string());
        };
        if let Some(arr) = val.get_mut("targetInfos").and_then(Value::as_array_mut) {
            arr.retain(|entry| {
                let tid = entry
                    .get("targetId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let url = entry.get("url").and_then(Value::as_str).unwrap_or_default();
                tid == self.target_id && !is_forbidden_target_id(tid) && is_allowed_preview_url(url)
            });
        }
        serde_json::to_string(&val)
            .map_err(|_| BrokerError::new(BrokerErrorCode::CdpFailed, "target filter failed"))
    }

    /// Cleanly detaches an active session, freeing the target for a future authorized attach.
    pub fn detach(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
    ) -> Result<(), BrokerError> {
        self.verifier.verify_peer(peer)?;
        self.validate_target_id(target_id)?;
        let mut guard = self
            .active_session
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        let Some(active) = guard.as_ref() else {
            return Err(BrokerError::new(
                BrokerErrorCode::Disconnected,
                "no active preview attachment",
            ));
        };
        if active.session_handle != session_handle || &active.peer != peer {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "session handle does not match attached peer",
            ));
        }
        *guard = None;
        Ok(())
    }

    /// Releases an exclusive session when the pipe drops unexpectedly.
    pub fn drop_connection(&self, session_handle: &str) {
        if let Ok(mut guard) = self.active_session.lock() {
            if guard
                .as_ref()
                .is_some_and(|s| s.session_handle == session_handle)
            {
                *guard = None;
            }
        }
    }
}

/// Verifies local same-user, same-session peers (and optional PID constraint).
pub struct SameUserPeerVerifier {
    pub expected_sid: String,
    pub expected_session_id: u32,
    pub expected_pid: Option<u32>,
}

impl PeerVerifier for SameUserPeerVerifier {
    fn verify_peer(&self, peer: &BrokerPeer) -> Result<(), BrokerError> {
        if !peer.local
            || peer.sid != self.expected_sid
            || peer.session_id != self.expected_session_id
        {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "peer SID/session mismatch",
            ));
        }
        if let Some(pid) = self.expected_pid {
            if peer.pid != pid {
                return Err(BrokerError::new(
                    BrokerErrorCode::UnauthorizedPeer,
                    "peer PID mismatch",
                ));
            }
        }
        Ok(())
    }
}

/// Resolves the current process's Windows terminal services session ID via `TokenSessionId`.
#[cfg(windows)]
pub fn current_process_session_id() -> Result<u32, BrokerError> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{GetTokenInformation, TokenSessionId, TOKEN_QUERY};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns pseudo-handle; OpenProcessToken writes token handle on success.
    let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if ok == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "OpenProcessToken failed",
        ));
    }
    let mut session_id: u32 = 0;
    let mut returned: u32 = 0;
    // SAFETY: `session_id` is a valid mutable u32 matching TokenSessionId size.
    let info_ok = unsafe {
        GetTokenInformation(
            token,
            TokenSessionId,
            (&mut session_id as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
            &mut returned,
        )
    };
    // SAFETY: CloseHandle releases the token handle opened above.
    unsafe {
        CloseHandle(token);
    }
    if info_ok == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "GetTokenInformation(TokenSessionId) failed",
        ));
    }
    Ok(session_id)
}

#[cfg(windows)]
fn resolve_pipe_peer(
    pipe: &tokio::net::windows::named_pipe::NamedPipeServer,
) -> Result<BrokerPeer, BrokerError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::Pipes::{
        GetNamedPipeClientProcessId, GetNamedPipeClientSessionId,
    };

    let raw_handle = pipe.as_raw_handle() as HANDLE;
    let mut pid: u32 = 0;
    let mut session_id: u32 = 0;
    // SAFETY: `raw_handle` is a live connected NamedPipeServer handle; output pointers are valid u32s.
    let ok_pid = unsafe { GetNamedPipeClientProcessId(raw_handle, &mut pid) };
    // SAFETY: `raw_handle` is a live connected NamedPipeServer handle.
    let ok_sid = unsafe { GetNamedPipeClientSessionId(raw_handle, &mut session_id) };
    if ok_pid == 0 || ok_sid == 0 || pid == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "unable to query kernel named-pipe peer identity",
        ));
    }

    let sid = crate::user::process_user_sid(pid).map_err(|_| {
        BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "unable to resolve peer process SID",
        )
    })?;
    Ok(BrokerPeer {
        local: true,
        pid,
        sid,
        session_id,
    })
}

fn error_reply(id: &str, err: BrokerError) -> String {
    json!({
        "v": PREVIEW_BROKER_VERSION,
        "id": if id.is_empty() { "err-1" } else { id },
        "type": "broker.error",
        "payload": {
            "code": err.code.as_str(),
            "message": err.message,
        }
    })
    .to_string()
}

fn dispatch_broker_line<V: PeerVerifier, B: CdpTransportBackend>(
    broker: &PreviewCdpBroker<V, B>,
    peer: &BrokerPeer,
    line: &str,
    bound_session: &mut Option<String>,
) -> String {
    let frame = match parse_broker_frame(line) {
        Ok(f) => f,
        Err(err) => return error_reply("err-1", err),
    };
    let id = frame.id.as_str();
    let Some(obj) = frame.payload.as_object() else {
        return error_reply(
            id,
            BrokerError::new(BrokerErrorCode::Malformed, "invalid payload"),
        );
    };

    let req_str = |key: &str| -> Result<&str, BrokerError> {
        obj.get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| BrokerError::new(BrokerErrorCode::Malformed, "missing required string"))
    };

    match frame.kind.as_str() {
        "broker.attach" => {
            if !obj
                .keys()
                .all(|k| matches!(k.as_str(), "targetId" | "sessionHandle" | "attachNonce"))
            {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "unexpected attach field"),
                );
            }
            let Ok(target_id) = req_str("targetId") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid attach targetId"),
                );
            };
            let Ok(session_handle) = req_str("sessionHandle") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid attach sessionHandle"),
                );
            };
            let Ok(attach_nonce) = req_str("attachNonce") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid attach nonce"),
                );
            };
            match broker.attach(peer, target_id, session_handle, attach_nonce) {
                Ok(()) => {
                    *bound_session = Some(session_handle.to_string());
                    json!({
                        "v": PREVIEW_BROKER_VERSION,
                        "id": id,
                        "type": "broker.attach.ack",
                        "payload": {
                            "targetId": target_id,
                            "sessionHandle": session_handle,
                            "isolationVerdict": "proven"
                        }
                    })
                    .to_string()
                }
                Err(err) => error_reply(id, err),
            }
        }
        "broker.cdp.call" => {
            if !obj.keys().all(|k| {
                matches!(
                    k.as_str(),
                    "targetId" | "sessionHandle" | "method" | "paramsJson"
                )
            }) {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "unexpected cdp call field"),
                );
            }
            let Ok(target_id) = req_str("targetId") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid targetId"),
                );
            };
            let Ok(session_handle) = req_str("sessionHandle") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid sessionHandle"),
                );
            };
            let Ok(method) = req_str("method") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid method"),
                );
            };
            let Ok(params_json) = req_str("paramsJson") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid paramsJson"),
                );
            };
            match broker.call_cdp(peer, target_id, session_handle, method, params_json) {
                Ok(result_json) => json!({
                    "v": PREVIEW_BROKER_VERSION,
                    "id": id,
                    "type": "broker.cdp.result",
                    "payload": {
                        "targetId": target_id,
                        "sessionHandle": session_handle,
                        "resultJson": result_json
                    }
                })
                .to_string(),
                Err(err) => error_reply(id, err),
            }
        }
        "broker.detach" => {
            if !obj
                .keys()
                .all(|k| matches!(k.as_str(), "targetId" | "sessionHandle"))
            {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "unexpected detach field"),
                );
            }
            let Ok(target_id) = req_str("targetId") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid detach targetId"),
                );
            };
            let Ok(session_handle) = req_str("sessionHandle") else {
                return error_reply(
                    id,
                    BrokerError::new(BrokerErrorCode::Malformed, "invalid detach sessionHandle"),
                );
            };
            match broker.detach(peer, target_id, session_handle) {
                Ok(()) => {
                    *bound_session = None;
                    json!({
                        "v": PREVIEW_BROKER_VERSION,
                        "id": id,
                        "type": "broker.attach.ack",
                        "payload": {
                            "targetId": target_id,
                            "sessionHandle": session_handle,
                            "isolationVerdict": "proven"
                        }
                    })
                    .to_string()
                }
                Err(err) => error_reply(id, err),
            }
        }
        _ => error_reply(
            id,
            BrokerError::new(
                BrokerErrorCode::Malformed,
                "unsupported inbound broker message type",
            ),
        ),
    }
}

/// First-instance Windows named-pipe server exposing the authenticated `PreviewCdpBroker`.
#[cfg(windows)]
pub struct Win32PipeBrokerServer {
    pipe_name: String,
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    is_attached_fn: Arc<dyn Fn(&str) -> bool + Send + Sync>,
}

#[cfg(windows)]
impl Win32PipeBrokerServer {
    pub async fn bind<V: PeerVerifier + 'static, B: CdpTransportBackend + 'static>(
        pipe_name: &str,
        broker: Arc<PreviewCdpBroker<V, B>>,
    ) -> Result<Self, BrokerError> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::windows::named_pipe::ServerOptions;

        let initial = ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true)
            .max_instances(1)
            .create(pipe_name)
            .map_err(|err| {
                BrokerError::new(
                    BrokerErrorCode::AlreadyAttached,
                    format!("pipe broker endpoint unavailable: {err}"),
                )
            })?;

        let owned_name = pipe_name.to_string();
        let loop_name = owned_name.clone();
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let attached_broker = Arc::clone(&broker);
        let is_attached_fn: Arc<dyn Fn(&str) -> bool + Send + Sync> =
            Arc::new(move |target_id: &str| attached_broker.is_target_attached(target_id));

        let task = tokio::spawn(async move {
            let mut current = Some(initial);
            loop {
                let server = match current.take() {
                    Some(s) => s,
                    None => match ServerOptions::new()
                        .first_pipe_instance(true)
                        .reject_remote_clients(true)
                        .max_instances(1)
                        .create(&loop_name)
                    {
                        Ok(s) => s,
                        Err(_) => break,
                    },
                };

                tokio::select! {
                    _ = &mut shutdown_rx => {
                        drop(server);
                        break;
                    }
                    accept_res = server.connect() => {
                        if accept_res.is_err() {
                            drop(server);
                            break;
                        }
                        let peer = match resolve_pipe_peer(&server) {
                            Ok(p) => p,
                            Err(_) => {
                                drop(server);
                                continue;
                            }
                        };
                        let (reader, mut writer) = tokio::io::split(server);
                        let mut lines = BufReader::new(reader).lines();
                        let mut bound_session: Option<String> = None;

                        loop {
                            tokio::select! {
                                _ = &mut shutdown_rx => {
                                    if let Some(sess) = bound_session.take() {
                                        broker.drop_connection(&sess);
                                    }
                                    return;
                                }
                                line_res = lines.next_line() => {
                                    match line_res {
                                        Ok(Some(line)) => {
                                            let trimmed = line.trim();
                                            if trimmed.is_empty() {
                                                continue;
                                            }
                                            let reply = dispatch_broker_line(
                                                &broker,
                                                &peer,
                                                trimmed,
                                                &mut bound_session,
                                            );
                                            if writer.write_all(reply.as_bytes()).await.is_err()
                                                || writer.write_all(b"\n").await.is_err()
                                                || writer.flush().await.is_err()
                                            {
                                                break;
                                            }
                                        }
                                        _ => break,
                                    }
                                }
                            }
                        }

                        if let Some(sess) = bound_session.take() {
                            broker.drop_connection(&sess);
                        }
                        drop(lines);
                        drop(writer);
                    }
                }
            }
        });

        Ok(Self {
            pipe_name: owned_name,
            shutdown_tx: Some(shutdown_tx),
            task: Some(task),
            is_attached_fn,
        })
    }

    pub fn pipe_name(&self) -> &str {
        &self.pipe_name
    }

    pub fn is_target_attached(&self, target_id: &str) -> bool {
        (self.is_attached_fn)(target_id)
    }

    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
