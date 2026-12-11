//! Envelope, version and type validation for engine pipe frames (Rust side of R4).
//!
//! Payloads are validated in full by the Zod schemas in `packages/shared`; the shell
//! checks the envelope before relaying a frame. Both sides share the compat fixture
//! `packages/shared/fixtures/protocol-v1.json`.

use serde::Deserialize;
use serde_json::Value;
use std::fmt;

/// Wire protocol version this shell speaks.
pub const PROTOCOL_VERSION: i64 = 1;

/// Every v1 message type; must equal `MESSAGE_TYPES` in `packages/shared/src/protocol.ts`.
pub const MESSAGE_TYPES: [&str; 249] = [
    "hello",
    "hello.ack",
    "engine.status.get",
    "engine.status",
    "engine.quit",
    "stream.start",
    "stream.stop",
    "abort.all",
    "stream.token",
    "stream.settled",
    "error",
    "appearance.state.get",
    "appearance.state",
    "appearance.settings.update",
    "theme.scan",
    "theme.scan.result",
    "theme.import.file",
    "theme.import.result",
    "theme.delete",
    "thread.create",
    "thread.open",
    "thread.send",
    "turn.stop",
    "turn.retry",
    "checklist.toggle",
    "turn.display.get",
    "thread.accepted",
    "thread.snapshot",
    "checklist.stale",
    "turn.display",
    "thread.archive",
    "thread.pin",
    "thread.list",
    "thread.filter.set",
    "thread.filter.get",
    "search.query",
    "message.parts.get",
    "attachment.read",
    "grant.issue",
    "grant.revoke",
    "checklist.get",
    "turn.split",
    "thread.list.result",
    "thread.filter.result",
    "search.result",
    "message.parts.result",
    "attachment.result",
    "checklist.result",
    "turn.split.result",
    "blob.put",
    "blob.put.result",
    "blob.get",
    "blob.get.result",
    "direct.route.status.get",
    "direct.route.status",
    "harness.list",
    "harness.list.result",
    "harness.custom.upsert",
    "harness.switch",
    "harness.switched",
    "thread.worktree.set",
    "thread.worktree.result",
    "approval.list",
    "approval.list.result",
    "approval.respond",
    "approval.resolved",
    "project.import",
    "project.create",
    "project.worktree.create",
    "project.worktree.created",
    "project.list",
    "project.list.result",
    "explorer.list",
    "explorer.list.result",
    "explorer.read",
    "explorer.read.result",
    "git.status",
    "git.status.result",
    "git.diff",
    "git.diff.result",
    "git.hunk.apply",
    "git.commit",
    "git.mutation.result",
    "git.log",
    "git.log.result",
    "git.blame",
    "git.blame.result",
    "git.branches",
    "git.branches.result",
    "git.branch.action",
    "git.sync",
    "terminal.open",
    "terminal.opened",
    "terminal.write",
    "terminal.resize",
    "terminal.read",
    "terminal.output",
    "terminal.close",
    "terminal.ack",
    "terminal.profiles",
    "terminal.profiles.result",
    "workspace.apps.list",
    "workspace.apps.list.result",
    "workspace.openExternal",
    "workspace.openExternal.result",
    "provider.roster.get",
    "provider.roster",
    "provider.upsert",
    "provider.upsert.result",
    "provider.enable",
    "provider.enable.result",
    "provider.bindings.set",
    "provider.bindings.set.result",
    "provider.delete",
    "provider.delete.result",
    "provider.models.fetch",
    "provider.models.fetch.result",
    "provider.models.probe",
    "provider.models.probe.result",
    "provider.model.add",
    "provider.model.add.result",
    "provider.model.remove",
    "provider.model.remove.result",
    "provider.model.update",
    "provider.model.update.result",
    "provider.test",
    "provider.test.result",
    "harness.probe",
    "harness.probe.result",
    "parallel.list",
    "parallel.list.result",
    "parallel.fanout",
    "parallel.fanout.result",
    "parallel.candidate.record",
    "parallel.candidate.result",
    "walkthrough.generate",
    "walkthrough.result",
    "fusion.start",
    "fusion.resolve",
    "fusion.result",
    "forge.grant.upsert",
    "forge.grant.result",
    "forge.action.run",
    "forge.action.result",
    "extensibility.list",
    "extensibility.list.result",
    "computer_use.grant.upsert",
    "computer_use.grant.result",
    "computer_use.action.preview",
    "computer_use.action.result",
    "computer_use.abort",
    "vault.request.create",
    "vault.request.revoke",
    "vault.request.result",
    "mcp.server.upsert",
    "mcp.server.result",
    "mcp.tool.invoke",
    "mcp.tool.result",
    "plugin.register",
    "plugin.block.action",
    "plugin.result",
    "automation.list",
    "automation.list.result",
    "paired.client.pair",
    "paired.client.revoke",
    "paired.client.result",
    "paired.client.command",
    "paired.client.command.result",
    "remote.worker.lease.create",
    "remote.worker.reconcile",
    "remote.worker.result",
    "workflow.upsert",
    "workflow.run.start",
    "workflow.result",
    "schedule.upsert",
    "schedule.evaluate",
    "schedule.result",
    "bridge.binding.upsert",
    "bridge.command.dispatch",
    "bridge.result",
    "qualification.status",
    "qualification.status.result",
    "backup.create",
    "backup.create.result",
    "backup.restore",
    "backup.restore.result",
    "update.stage",
    "update.result",
    "benchmark.run",
    "benchmark.result",
    "browser.tabs.load",
    "browser.tabs.save",
    "browser.tabs.state",
    "context.settings.get",
    "context.settings.update",
    "context.settings",
    "context.stats.get",
    "context.stats",
    "context.cache.clear",
    "context.switch.preflight",
    "context.switch.preflight.result",
    "context.compact.run",
    "context.compact.result",
    "tools.optional.probe",
    "tools.optional.install",
    "tools.optional.state",
    "tools.optional.schemas.get",
    "tools.optional.schemas",
    "ui_spec_patch",
    "ui_interaction_submit",
    "ui_action_result",
    "turn.rewind",
    "turn.rewind.result",
    "turn.rewind.symbol",
    "turn.rewind.symbol.result",
    "queue.list",
    "queue.cancel",
    "queue.promote",
    "queue.items",
    "queue.updated",
    "checkpoint.list",
    "checkpoint.list.result",
    "subagent.update",
    "subagent.list",
    "subagent.list.result",
    "subagent.abort",
    "subagent.abort.result",
    "subagent.spawn",
    "subagent.spawn.result",
    "genui.bridge.call",
    "genui.bridge.result",
    "subagents.settings.get",
    "subagents.settings.set",
    "subagents.settings.result",
    "subagent.dispatch",
    "subagent.dispatch.result",
    "subagents.repoAgents.scan",
    "subagents.repoAgents.scan.result",
    "subagents.repoAgents.import",
    "usage.settings.get",
    "usage.settings.set",
    "usage.settings.result",
    "project.settings.get",
    "project.settings.set",
    "project.settings.result",
    "skills.list",
    "skills.list.result",
    "projects.importExternal",
    "projects.importExternal.result",
];

const MAX_ID_CHARS: usize = 64;

/// A frame whose envelope, version and type have been validated.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    /// Protocol version (always `PROTOCOL_VERSION` once validated).
    pub v: i64,
    /// Message id, 1 to 64 characters.
    pub id: String,
    /// Message type, one of `MESSAGE_TYPES`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Type-specific payload object (validated by the TypeScript side).
    pub payload: Value,
}

/// Why a frame was rejected. Messages never include payload values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    /// Not JSON, wrong shape, unknown key or unknown type.
    Malformed(String),
    /// An integer version other than `PROTOCOL_VERSION`.
    UnsupportedVersion(i64),
}

impl ProtocolError {
    /// Stable code shared with the TypeScript `ProtocolError.code`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Malformed(_) => "malformed",
            Self::UnsupportedVersion(_) => "unsupported_version",
        }
    }
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(reason) => write!(f, "malformed message: {reason}"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported protocol version {v}"),
        }
    }
}

impl std::error::Error for ProtocolError {}

fn malformed(reason: impl Into<String>) -> ProtocolError {
    ProtocolError::Malformed(reason.into())
}

/// Validates one raw frame.
///
/// # Examples
/// ```
/// use usagii_lib::protocol::parse_envelope;
/// let env = parse_envelope(r#"{"v":1,"id":"m1","type":"abort.all","payload":{}}"#).unwrap();
/// assert_eq!(env.kind, "abort.all");
/// ```
pub fn parse_envelope(raw: &str) -> Result<Envelope, ProtocolError> {
    let value: Value = serde_json::from_str(raw).map_err(|e| malformed(e.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(malformed("message must be a JSON object"));
    };
    match obj.get("v").and_then(Value::as_i64) {
        Some(v) if v != PROTOCOL_VERSION => return Err(ProtocolError::UnsupportedVersion(v)),
        Some(_) => {}
        None => return Err(malformed("v must be an integer")),
    }
    let env: Envelope = serde_json::from_value(value).map_err(|e| malformed(e.to_string()))?;
    if env.id.is_empty() || env.id.chars().count() > MAX_ID_CHARS {
        return Err(malformed("id must be 1 to 64 characters"));
    }
    if !MESSAGE_TYPES.contains(&env.kind.as_str()) {
        return Err(malformed(format!("unknown message type {}", env.kind)));
    }
    if !env.payload.is_object() {
        return Err(malformed("payload must be an object"));
    }
    Ok(env)
}

// ---- Additive durable v1 request payloads ---------------------------------

/// Terminal shell profiles; must equal `TERMINAL_PROFILE_IDS` in `packages/shared/src/m4-protocol.ts`.
pub const TERMINAL_PROFILE_IDS: [&str; 9] = [
    "pwsh",
    "powershell",
    "cmd",
    "gitbash",
    "wsl",
    "zsh",
    "bash",
    "fish",
    "sh",
];

/// Fixed diagnostic for every durable payload rejection. No keys or values are echoed.
pub const DURABLE_REJECTED: &str = "invalid durable v1 request";

fn durable_rejected() -> ProtocolError {
    ProtocolError::Malformed(DURABLE_REJECTED.to_owned())
}

const MAX_I64: i128 = 9_223_372_036_854_775_807;

/// Canonical decimal string in the signed SQLite int64 range (no sign, leading
/// zero, exponent or JS-number coercion).
pub fn is_canonical_cursor(s: &str) -> bool {
    if s.is_empty() || s.len() > 19 {
        return false;
    }
    let bytes = s.as_bytes();
    if bytes[0] == b'0' {
        return s == "0";
    }
    if !bytes.iter().all(|b| b.is_ascii_digit()) {
        return false;
    }
    match s.parse::<i128>() {
        Ok(n) => n <= MAX_I64,
        Err(_) => false,
    }
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, c) in b.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if *c != b'-' {
                return false;
            }
        } else if !c.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn is_identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'+' | b'-'))
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_valid_image_media_type(s: &str) -> bool {
    matches!(s, "image/png" | "image/jpeg" | "image/webp" | "image/gif")
}

fn is_bounded_base64_image(s: &str) -> bool {
    const MAX_BYTES: usize = 16 * 1024 * 1024;
    if s.is_empty() || !s.len().is_multiple_of(4) || s.len() > 22_369_624 {
        return false;
    }
    let bytes = s.as_bytes();
    let pad = if bytes.ends_with(b"==") {
        2
    } else if bytes.ends_with(b"=") {
        1
    } else {
        0
    };
    let body = &bytes[..bytes.len() - pad];
    if !body
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'+' | b'/'))
    {
        return false;
    }
    let decoded = (bytes.len() / 4) * 3 - pad;
    decoded > 0 && decoded <= MAX_BYTES
}

fn validate_send_part(part: &Value) -> Result<(), ProtocolError> {
    let obj = part.as_object().ok_or_else(durable_rejected)?;
    match require_str(obj, "kind")? {
        "text" => {
            require_only(obj, &["kind", "text"])?;
            let Some(text) = obj.get("text").and_then(Value::as_str) else {
                return Err(durable_rejected());
            };
            if text.is_empty() || text.len() > 16_384 {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "image" => {
            require_only(
                obj,
                &["kind", "digest", "mediaType", "width", "height", "label"],
            )?;
            if !is_sha256_hex(require_str(obj, "digest")?)
                || !is_valid_image_media_type(require_str(obj, "mediaType")?)
                || !bounded_text(obj.get("label"), 1, 256)
            {
                return Err(durable_rejected());
            }
            match (
                as_nonnegative_int(obj.get("width")),
                as_nonnegative_int(obj.get("height")),
            ) {
                (Some(1..=16_384), Some(1..=16_384)) => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "forge_ref" => {
            require_only(obj, &["kind", "refId", "label", "resourceKind", "caret"])?;
            if !is_identifier(require_str(obj, "refId")?) || !bounded_text(obj.get("label"), 1, 256)
            {
                return Err(durable_rejected());
            }
            if !matches!(require_str(obj, "resourceKind")?, "issue" | "pr") {
                return Err(durable_rejected());
            }
            if as_nonnegative_int(obj.get("caret")).is_none() {
                return Err(durable_rejected());
            }
            Ok(())
        }
        _ => Err(durable_rejected()),
    }
}

/// Model ids: 1..=200 printable ASCII bytes, no spaces (mirrors `modelIdSchema`).
fn is_model_id(s: &str) -> bool {
    (1..=200).contains(&s.len()) && s.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

fn as_nonnegative_int(value: Option<&Value>) -> Option<i64> {
    let n = value?.as_i64()?;
    (n >= 0).then_some(n)
}

fn bounded_text(value: Option<&Value>, min: usize, max: usize) -> bool {
    let Some(s) = value.and_then(Value::as_str) else {
        return false;
    };
    let len = s.len();
    len >= min && len <= max && !s.trim().is_empty()
}

/// Same contract as [`bounded_text`], but the bound is measured in characters like the Zod
/// `.min`/`.max` it mirrors. Byte lengths would reject multi-byte text the TS side accepts
/// (e.g. a 41-char Japanese `role` is 123 UTF-8 bytes but only 41 characters).
fn bounded_chars(value: Option<&Value>, min: usize, max: usize) -> bool {
    let Some(s) = value.and_then(Value::as_str) else {
        return false;
    };
    let len = s.chars().count();
    len >= min && len <= max && !s.trim().is_empty()
}

fn require_only(
    obj: &serde_json::Map<String, Value>,
    allowed: &[&str],
) -> Result<(), ProtocolError> {
    if obj.keys().all(|k| allowed.contains(&k.as_str())) {
        Ok(())
    } else {
        Err(durable_rejected())
    }
}

fn require_str<'a>(
    obj: &'a serde_json::Map<String, Value>,
    key: &str,
) -> Result<&'a str, ProtocolError> {
    obj.get(key)
        .and_then(Value::as_str)
        .ok_or_else(durable_rejected)
}

fn require_uuid(obj: &serde_json::Map<String, Value>, key: &str) -> Result<(), ProtocolError> {
    if is_uuid(require_str(obj, key)?) {
        Ok(())
    } else {
        Err(durable_rejected())
    }
}

/// Request types that exist on the wire (`MESSAGE_TYPES`) but that the webview must never
/// send. `subagent.spawn` and `genui.bridge.call` are issued only by the engine's
/// `--mcp-spawn-bridge` subprocess (bridge-token authenticated), which connects to the engine
/// pipe directly and never goes through this Rust shell.
pub const WEBVIEW_FORBIDDEN_REQUEST_TYPES: [&str; 2] = ["subagent.spawn", "genui.bridge.call"];

/// True when `kind` is a request the webview must not send (see
/// `WEBVIEW_FORBIDDEN_REQUEST_TYPES`).
pub fn is_webview_forbidden_request(kind: &str) -> bool {
    WEBVIEW_FORBIDDEN_REQUEST_TYPES.contains(&kind)
}

/// Payload contract of `subagent.spawn` (mirror of the TS schema). Not reachable through
/// `validate_durable_request`, which rejects the type outright for webview callers.
pub fn validate_subagent_spawn_payload(payload: &Value) -> Result<(), ProtocolError> {
    let obj = payload.as_object().ok_or_else(durable_rejected)?;
    require_only(
        obj,
        &["token", "profileId", "task", "stepLabels", "claimFilePaths"],
    )?;
    if !bounded_text(obj.get("token"), 16, 128)
        || !bounded_text(obj.get("profileId"), 1, 64)
        || !bounded_text(obj.get("task"), 1, 16_384)
    {
        return Err(durable_rejected());
    }
    if let Some(labels) = obj.get("stepLabels") {
        let arr = labels.as_array().ok_or_else(durable_rejected)?;
        if arr.is_empty() || arr.len() > 5 {
            return Err(durable_rejected());
        }
        if !arr.iter().all(|v| bounded_text(Some(v), 1, 160)) {
            return Err(durable_rejected());
        }
    }
    if let Some(paths) = obj.get("claimFilePaths") {
        let arr = paths.as_array().ok_or_else(durable_rejected)?;
        if arr.len() > 64 {
            return Err(durable_rejected());
        }
        if !arr
            .iter()
            .all(|v| v.as_str().is_some_and(is_relative_worktree_path))
        {
            return Err(durable_rejected());
        }
    }
    Ok(())
}

/// Strict validation of a durable v1 request payload. This is separate from
/// `parse_envelope` (which stays envelope-level for historical compatibility);
/// it is used before dispatch and rejects credential/authority fields and bad
/// bounds with one fixed diagnostic. Webview-forbidden types
/// (`WEBVIEW_FORBIDDEN_REQUEST_TYPES`, e.g. `subagent.spawn`) are always rejected.
pub fn validate_durable_request(kind: &str, payload: &Value) -> Result<(), ProtocolError> {
    let obj = payload.as_object().ok_or_else(durable_rejected)?;
    match kind {
        "thread.create" => {
            require_only(obj, &["title"])?;
            if bounded_text(obj.get("title"), 1, 256) {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        "thread.open" => {
            require_only(obj, &["threadId", "afterSeq", "limit"])?;
            require_uuid(obj, "threadId")?;
            match obj.get("afterSeq") {
                Some(Value::Null) => {}
                Some(Value::String(s)) if is_canonical_cursor(s) => {}
                _ => return Err(durable_rejected()),
            }
            match as_nonnegative_int(obj.get("limit")) {
                Some(1..=16) => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "thread.send" => {
            require_only(
                obj,
                &[
                    "threadId",
                    "prompt",
                    "presetId",
                    "route",
                    "harnessId",
                    "parts",
                    "modelId",
                    "providerId",
                    "effort",
                    "permission",
                    "renderMode",
                    "activeSkillPaths",
                    "sandboxPolicy",
                    "approvalMode",
                    "queueMode",
                ],
            )?;
            require_uuid(obj, "threadId")?;
            if !bounded_text(obj.get("prompt"), 1, 16_384) {
                return Err(durable_rejected());
            }
            if let Some(skills) = obj.get("activeSkillPaths") {
                let skills = skills.as_array().ok_or_else(durable_rejected)?;
                if skills.len() > 8
                    || skills.iter().any(|skill| {
                        !skill.as_str().is_some_and(|path| {
                            !path.is_empty() && path.encode_utf16().count() <= 512
                        })
                    })
                {
                    return Err(durable_rejected());
                }
            }
            match require_str(obj, "presetId")? {
                "builder" | "reviewer" => {}
                _ => return Err(durable_rejected()),
            }
            match require_str(obj, "route")? {
                "fake" | "openrouter" | "acp" => {}
                _ => return Err(durable_rejected()),
            }
            if let Some(harness_val) = obj.get("harnessId") {
                match harness_val {
                    Value::Null => {}
                    Value::String(s) if is_identifier(s) => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if let Some(parts) = obj.get("parts") {
                let items = parts.as_array().ok_or_else(durable_rejected)?;
                if items.len() > 128 {
                    return Err(durable_rejected());
                }
                for item in items {
                    validate_send_part(item)?;
                }
            }
            if let Some(model) = obj.get("modelId") {
                if !model.as_str().is_some_and(is_model_id) {
                    return Err(durable_rejected());
                }
            }
            if let Some(provider) = obj.get("providerId") {
                if !provider.as_str().is_some_and(is_identifier) {
                    return Err(durable_rejected());
                }
            }
            if let Some(effort) = obj.get("effort") {
                if !matches!(
                    effort.as_str(),
                    Some("default" | "low" | "medium" | "high" | "xhigh" | "max")
                ) {
                    return Err(durable_rejected());
                }
            }
            if let Some(permission) = obj.get("permission") {
                if !matches!(permission.as_str(), Some("full" | "ask" | "read_only")) {
                    return Err(durable_rejected());
                }
            }
            if let Some(render_mode) = obj.get("renderMode") {
                if !matches!(render_mode.as_str(), Some("auto" | "cards" | "text-only")) {
                    return Err(durable_rejected());
                }
            }
            if let Some(sandbox) = obj.get("sandboxPolicy") {
                if !matches!(
                    sandbox.as_str(),
                    Some("read-only" | "workspace" | "full-access")
                ) {
                    return Err(durable_rejected());
                }
            }
            if let Some(approval) = obj.get("approvalMode") {
                if !matches!(approval.as_str(), Some("on-request" | "auto")) {
                    return Err(durable_rejected());
                }
            }
            if let Some(queue_mode) = obj.get("queueMode") {
                if !matches!(queue_mode.as_str(), Some("steer" | "queue")) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "turn.rewind" => {
            require_only(obj, &["threadId", "turnId", "scope"])?;
            require_uuid(obj, "threadId")?;
            require_uuid(obj, "turnId")?;
            if let Some(scope) = obj.get("scope") {
                if !matches!(scope.as_str(), Some("code" | "conversation" | "both")) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "turn.rewind.symbol" => {
            require_only(
                obj,
                &["threadId", "turnId", "filePath", "symbolName", "kind", "worktreePath"],
            )?;
            require_uuid(obj, "threadId")?;
            require_uuid(obj, "turnId")?;
            if !bounded_text(obj.get("filePath"), 1, 1024)
                || !bounded_text(obj.get("symbolName"), 1, 256)
            {
                return Err(durable_rejected());
            }
            if let Some(kind) = obj.get("kind") {
                if !bounded_text(Some(kind), 1, 64) {
                    return Err(durable_rejected());
                }
            }
            if let Some(worktree_path) = obj.get("worktreePath") {
                if !bounded_chars(Some(worktree_path), 1, 4096) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "queue.list" | "checkpoint.list" => {
            require_only(obj, &["threadId"])?;
            require_uuid(obj, "threadId")?;
            Ok(())
        }
        "queue.cancel" | "queue.promote" => {
            require_only(obj, &["threadId", "itemId"])?;
            require_uuid(obj, "threadId")?;
            if bounded_text(obj.get("itemId"), 1, 128) {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        "subagent.list" => {
            require_only(obj, &["threadId", "turnId"])?;
            require_uuid(obj, "threadId")?;
            if let Some(tid) = obj.get("turnId") {
                if !tid.as_str().is_some_and(is_uuid) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "subagent.abort" => {
            require_only(obj, &["threadId", "runId"])?;
            require_uuid(obj, "threadId")?;
            if bounded_text(obj.get("runId"), 1, 128) {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        // Webview-forbidden: only the engine's own `--mcp-spawn-bridge` subprocess may spawn a
        // subagent, and it talks to the engine pipe directly, never through this Rust shell.
        // The type stays in `MESSAGE_TYPES` (envelope parity with TS) and its payload contract
        // stays checked by `validate_subagent_spawn_payload`.
        kind if is_webview_forbidden_request(kind) => Err(durable_rejected()),
        "subagents.settings.get" => {
            require_only(obj, &[])?;
            Ok(())
        }
        "subagents.settings.set" => validate_subagents_settings_set(obj),
        // User-initiated dispatch (`/spawn:` in the composer). Unlike `subagent.spawn` it carries
        // no bridge token: the webview user is the caller, so it stays webview-allowed.
        "subagent.dispatch" => {
            require_only(obj, &["threadId", "profileId", "task"])?;
            require_uuid(obj, "threadId")?;
            if bounded_text(obj.get("profileId"), 1, 64) && bounded_text(obj.get("task"), 1, 16_384)
            {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        "subagents.repoAgents.scan" => {
            require_only(obj, &["threadId", "includeForeign"])?;
            if let Some(thread) = obj.get("threadId") {
                if !thread.as_str().is_some_and(is_uuid) {
                    return Err(durable_rejected());
                }
            }
            if let Some(include_foreign) = obj.get("includeForeign") {
                if !matches!(include_foreign, Value::Bool(_)) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "subagents.repoAgents.import" => {
            require_only(obj, &["profiles"])?;
            let profiles = obj
                .get("profiles")
                .and_then(Value::as_array)
                .ok_or_else(durable_rejected)?;
            if profiles.is_empty() || profiles.len() > 16 {
                return Err(durable_rejected());
            }
            // Import merges by id, so a repeated id in one frame is a client bug (the last one
            // would silently win).
            let mut seen_ids: Vec<&str> = Vec::with_capacity(profiles.len());
            for entry in profiles {
                let p = entry.as_object().ok_or_else(durable_rejected)?;
                if let Some(id) = p.get("id").and_then(Value::as_str) {
                    if seen_ids.contains(&id) {
                        return Err(durable_rejected());
                    }
                    seen_ids.push(id);
                }
                validate_subagent_profile(p)?;
            }
            Ok(())
        }
        "usage.settings.get" => {
            require_only(obj, &[])?;
            Ok(())
        }
        "usage.settings.set" => validate_usage_settings_set(obj),
        "project.settings.get" => {
            require_only(obj, &["rootPath"])?;
            if !bounded_text(obj.get("rootPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "project.settings.set" => validate_project_settings_set(obj),
        "turn.stop" | "turn.retry" | "turn.display.get" => {
            if kind == "turn.display.get" {
                require_only(obj, &["threadId", "turnId", "afterByte"])?;
                if as_nonnegative_int(obj.get("afterByte")).is_none() {
                    return Err(durable_rejected());
                }
            } else {
                require_only(obj, &["threadId", "turnId"])?;
            }
            require_uuid(obj, "threadId")?;
            require_uuid(obj, "turnId")?;
            Ok(())
        }
        "checklist.toggle" => {
            require_only(
                obj,
                &[
                    "threadId",
                    "turnId",
                    "itemId",
                    "expectedRevision",
                    "checked",
                ],
            )?;
            require_uuid(obj, "threadId")?;
            require_uuid(obj, "turnId")?;
            if !is_identifier(require_str(obj, "itemId")?) {
                return Err(durable_rejected());
            }
            if as_nonnegative_int(obj.get("expectedRevision")).is_none() {
                return Err(durable_rejected());
            }
            if obj.get("checked").and_then(Value::as_bool).is_none() {
                return Err(durable_rejected());
            }
            Ok(())
        }
        // Thread-ops request frames: strict keys, fixed codes, no value echo.
        "thread.archive" | "thread.pin" => {
            require_only(
                obj,
                &[
                    "threadId",
                    if kind == "thread.archive" {
                        "archived"
                    } else {
                        "pinned"
                    },
                ],
            )?;
            require_uuid(obj, "threadId")?;
            let key = if kind == "thread.archive" {
                "archived"
            } else {
                "pinned"
            };
            if obj.get(key).and_then(Value::as_bool).is_none() {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "thread.list" | "search.query" => {
            let keys: &[&str] = if kind == "thread.list" {
                &["cursor", "limit"]
            } else {
                &["text", "cursor", "limit"]
            };
            require_only(obj, keys)?;
            match obj.get("cursor") {
                Some(Value::Null) => {}
                Some(Value::String(s)) if is_canonical_cursor(s) => {}
                _ => return Err(durable_rejected()),
            }
            match as_nonnegative_int(obj.get("limit")) {
                Some(1..=128) => {}
                _ => return Err(durable_rejected()),
            }
            if kind == "search.query" && !bounded_text(obj.get("text"), 1, 1024) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "thread.filter.set" => {
            require_only(obj, &["filter"])?;
            match require_str(obj, "filter")? {
                "active" | "archived" | "pinned" | "all" => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "thread.filter.get" => {
            require_only(obj, &[])?;
            Ok(())
        }
        "message.parts.get" | "checklist.get" | "turn.split" => {
            let keys: &[&str] = if kind == "message.parts.get" {
                &["threadId", "turnId", "afterOrdinal"]
            } else if kind == "turn.split" {
                &["threadId", "turnId", "caretByte"]
            } else {
                &["threadId", "turnId"]
            };
            require_only(obj, keys)?;
            require_uuid(obj, "threadId")?;
            require_uuid(obj, "turnId")?;
            if kind == "message.parts.get" && as_nonnegative_int(obj.get("afterOrdinal")).is_none()
            {
                return Err(durable_rejected());
            }
            if kind == "turn.split" && as_nonnegative_int(obj.get("caretByte")).is_none() {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "attachment.read" | "grant.issue" | "grant.revoke" => {
            let keys: &[&str] = if kind == "grant.issue" {
                &["refId", "scope"]
            } else if kind == "attachment.read" {
                &["threadId", "refId"]
            } else {
                &["refId"]
            };
            require_only(obj, keys)?;
            if kind == "attachment.read" && obj.contains_key("threadId") {
                require_uuid(obj, "threadId")?;
            }
            if !is_identifier(require_str(obj, "refId")?) {
                return Err(durable_rejected());
            }
            if kind == "grant.issue" {
                match require_str(obj, "scope")? {
                    "read" | "review" => {}
                    _ => return Err(durable_rejected()),
                }
            }
            Ok(())
        }
        "blob.put" => {
            require_only(obj, &["mediaType", "width", "height", "contentBase64"])?;
            if !is_valid_image_media_type(require_str(obj, "mediaType")?) {
                return Err(durable_rejected());
            }
            match (
                as_nonnegative_int(obj.get("width")),
                as_nonnegative_int(obj.get("height")),
            ) {
                (Some(1..=16_384), Some(1..=16_384)) => {}
                _ => return Err(durable_rejected()),
            }
            if !is_bounded_base64_image(require_str(obj, "contentBase64")?) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "blob.get" => {
            require_only(obj, &["digest", "kind"])?;
            if let Some(kind) = obj.get("kind") {
                if !matches!(kind.as_str(), Some("image") | Some("text")) {
                    return Err(durable_rejected());
                }
            }
            if is_sha256_hex(require_str(obj, "digest")?) {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        "direct.route.status.get" | "harness.list" | "project.list" => {
            require_only(obj, &[])?;
            Ok(())
        }
        "project.import" => {
            require_only(obj, &["rootPath", "name"])?;
            if !bounded_text(obj.get("rootPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            if obj.contains_key("name") && !bounded_text(obj.get("name"), 1, 128) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "project.create" => {
            if !bounded_text(obj.get("rootPath"), 1, 1024)
                || require_str(obj, "rootPath")?.trim().is_empty()
            {
                return Err(durable_rejected());
            }
            match require_str(obj, "mode")? {
                "blank" => {
                    require_only(obj, &["mode", "rootPath", "name"])?;
                    if obj.contains_key("name") && !bounded_text(obj.get("name"), 1, 128) {
                        return Err(durable_rejected());
                    }
                }
                "clone" => {
                    require_only(obj, &["mode", "rootPath", "url"])?;
                    let url = require_str(obj, "url")?;
                    if !bounded_text(obj.get("url"), 1, 2048)
                        || !(url.starts_with("https://") || url.starts_with("ssh://"))
                    {
                        return Err(durable_rejected());
                    }
                }
                _ => return Err(durable_rejected()),
            }
            Ok(())
        }
        "project.worktree.create" => {
            require_only(obj, &["projectId"])?;
            if !is_identifier(require_str(obj, "projectId")?) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "project.worktree.created" => {
            require_only(obj, &["worktreePath", "branch"])?;
            if !bounded_text(obj.get("worktreePath"), 1, 1024)
                || require_str(obj, "worktreePath")?.trim().is_empty()
                || !bounded_text(obj.get("branch"), 1, 128)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "explorer.list" => {
            require_only(obj, &["rootPath", "relPath"])?;
            if !bounded_text(obj.get("rootPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            if !optional_relative_worktree_path(obj.get("relPath")) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "explorer.read" => {
            require_only(obj, &["rootPath", "relPath"])?;
            if !bounded_text(obj.get("rootPath"), 1, 1024)
                || !obj
                    .get("relPath")
                    .and_then(Value::as_str)
                    .is_some_and(is_relative_worktree_path)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.status" => {
            require_only(obj, &["repoPath", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.diff" => {
            require_only(
                obj,
                &[
                    "repoPath",
                    "staged",
                    "filePath",
                    "oldFilePath",
                    "summaryOnly",
                    "distro",
                ],
            )?;
            if !bounded_text(obj.get("repoPath"), 1, 1024)
                || obj.get("staged").and_then(Value::as_bool).is_none()
            {
                return Err(durable_rejected());
            }
            if !optional_relative_worktree_path(obj.get("filePath"))
                || !optional_relative_worktree_path(obj.get("oldFilePath"))
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("summaryOnly")
                && obj.get("summaryOnly").and_then(Value::as_bool).is_none()
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.hunk.apply" => {
            require_only(
                obj,
                &[
                    "repoPath",
                    "mode",
                    "filePath",
                    "hunkPatch",
                    "expectedIndexVersion",
                    "distro",
                    "threadId",
                ],
            )?;
            if !bounded_text(obj.get("repoPath"), 1, 1024)
                || !is_sha256_hex(require_str(obj, "expectedIndexVersion")?)
            {
                return Err(durable_rejected());
            }
            let mode = require_str(obj, "mode")?;
            match mode {
                "stage_hunk" | "unstage_hunk" | "stage_file" | "unstage_file" | "revert_hunk"
                | "revert_file" => {
                    if !obj
                        .get("filePath")
                        .and_then(Value::as_str)
                        .is_some_and(is_relative_worktree_path)
                    {
                        return Err(durable_rejected());
                    }
                }
                "stage_all" | "unstage_all" => {
                    if !optional_relative_worktree_path(obj.get("filePath")) {
                        return Err(durable_rejected());
                    }
                }
                _ => return Err(durable_rejected()),
            }
            if obj.contains_key("hunkPatch") && !bounded_text(obj.get("hunkPatch"), 0, 262_144) {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            if obj.contains_key("threadId") && !is_uuid(require_str(obj, "threadId")?) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.branches" => {
            require_only(obj, &["repoPath", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.branch.action" => {
            require_only(obj, &["repoPath", "action", "branch", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            match require_str(obj, "action")? {
                "checkout" | "create" => {}
                _ => return Err(durable_rejected()),
            }
            let branch = require_str(obj, "branch")?;
            if !bounded_text(Some(&Value::String(branch.to_string())), 1, 128)
                || branch.starts_with('-')
                || branch.contains("..")
                || branch
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '\0' | '~' | '^' | ':' | '?' | '*' | '[' | '\\'))
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.sync" => {
            require_only(obj, &["repoPath", "action", "branch", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            match require_str(obj, "action")? {
                "pull" | "pull_origin" | "push" | "fetch" | "fetch_origin" | "stash_push"
                | "stash_pop" => {}
                _ => return Err(durable_rejected()),
            }
            if let Some(branch_val) = obj.get("branch") {
                let Some(branch) = branch_val.as_str() else {
                    return Err(durable_rejected());
                };
                if !bounded_text(Some(branch_val), 1, 128)
                    || branch.starts_with('-')
                    || branch.contains("..")
                    || branch
                        .chars()
                        .any(|c| c.is_whitespace() || matches!(c, '\0' | '~' | '^' | ':' | '?' | '*' | '[' | '\\'))
                {
                    return Err(durable_rejected());
                }
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.commit" => {
            require_only(
                obj,
                &["repoPath", "message", "expectedIndexVersion", "distro"],
            )?;
            if !bounded_text(obj.get("repoPath"), 1, 1024)
                || !bounded_text(obj.get("message"), 1, 4096)
                || !is_sha256_hex(require_str(obj, "expectedIndexVersion")?)
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.log" => {
            require_only(obj, &["repoPath", "limit", "filePath", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            if let Some(lim) = obj.get("limit") {
                match as_nonnegative_int(Some(lim)) {
                    Some(1..=200) => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if !optional_relative_worktree_path(obj.get("filePath")) {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "git.blame" => {
            require_only(obj, &["repoPath", "filePath", "distro"])?;
            if !bounded_text(obj.get("repoPath"), 1, 1024)
                || !obj
                    .get("filePath")
                    .and_then(Value::as_str)
                    .is_some_and(is_relative_worktree_path)
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "terminal.open" => {
            require_only(obj, &["worktreeRoot", "cols", "rows", "distro", "profile"])?;
            // Optional: no project open means the engine starts the shell in the home folder.
            if obj.contains_key("worktreeRoot") && !bounded_text(obj.get("worktreeRoot"), 1, 1024) {
                return Err(durable_rejected());
            }
            // Must equal `TERMINAL_PROFILE_IDS` in `packages/shared/src/m4-protocol.ts`.
            if obj.contains_key("profile")
                && !obj
                    .get("profile")
                    .and_then(Value::as_str)
                    .is_some_and(|p| TERMINAL_PROFILE_IDS.contains(&p))
            {
                return Err(durable_rejected());
            }
            match (
                as_nonnegative_int(obj.get("cols")),
                as_nonnegative_int(obj.get("rows")),
            ) {
                (Some(20..=400), Some(5..=120)) => {}
                _ => return Err(durable_rejected()),
            }
            if obj.contains_key("distro") && !bounded_text(obj.get("distro"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "terminal.write" => {
            require_only(obj, &["terminalId", "data"])?;
            if !is_identifier(require_str(obj, "terminalId")?)
                || obj
                    .get("data")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.len() > 65_536)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "terminal.resize" => {
            require_only(obj, &["terminalId", "cols", "rows"])?;
            if !is_identifier(require_str(obj, "terminalId")?) {
                return Err(durable_rejected());
            }
            match (
                as_nonnegative_int(obj.get("cols")),
                as_nonnegative_int(obj.get("rows")),
            ) {
                (Some(20..=400), Some(5..=120)) => {}
                _ => return Err(durable_rejected()),
            }
            Ok(())
        }
        "terminal.read" => {
            require_only(obj, &["terminalId", "afterByte"])?;
            if !is_identifier(require_str(obj, "terminalId")?)
                || as_nonnegative_int(obj.get("afterByte")).is_none()
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "terminal.close" => {
            require_only(obj, &["terminalId"])?;
            if !is_identifier(require_str(obj, "terminalId")?) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "harness.custom.upsert" => {
            require_only(
                obj,
                &[
                    "harnessId",
                    "displayName",
                    "command",
                    "args",
                    "envAllowlist",
                ],
            )?;
            let hid = require_str(obj, "harnessId")?;
            if !hid.starts_with("custom:") || !is_identifier(hid) {
                return Err(durable_rejected());
            }
            if !bounded_text(obj.get("displayName"), 1, 64)
                || !bounded_text(obj.get("command"), 1, 256)
            {
                return Err(durable_rejected());
            }
            if obj.get("args").and_then(Value::as_array).is_none()
                || obj.get("envAllowlist").and_then(Value::as_array).is_none()
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "harness.switch" => {
            require_only(
                obj,
                &["threadId", "targetRoute", "targetHarnessId", "budgetBytes"],
            )?;
            require_uuid(obj, "threadId")?;
            match require_str(obj, "targetRoute")? {
                "fake" | "openrouter" | "acp" => {}
                _ => return Err(durable_rejected()),
            }
            if let Some(hid) = obj.get("targetHarnessId") {
                match hid {
                    Value::Null => {}
                    Value::String(s) if is_identifier(s) => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if let Some(budget) = obj.get("budgetBytes") {
                match as_nonnegative_int(Some(budget)) {
                    Some(1024..=64_000) => {}
                    _ => return Err(durable_rejected()),
                }
            }
            Ok(())
        }
        "thread.worktree.set" => {
            require_only(obj, &["threadId", "rootPath"])?;
            require_uuid(obj, "threadId")?;
            if !bounded_text(obj.get("rootPath"), 1, 1024) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "approval.list" => {
            require_only(obj, &["threadId"])?;
            require_uuid(obj, "threadId")?;
            Ok(())
        }
        "approval.respond" => {
            require_only(obj, &["threadId", "requestId", "decision"])?;
            require_uuid(obj, "threadId")?;
            if !is_identifier(require_str(obj, "requestId")?) {
                return Err(durable_rejected());
            }
            match require_str(obj, "decision")? {
                "reject_once" | "allow_once" | "allow_tool_in_thread" => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "provider.roster.get"
        | "harness.probe"
        | "parallel.list"
        | "terminal.profiles"
        | "workspace.apps.list" => {
            require_only(obj, &[])?;
            Ok(())
        }
        "workspace.openExternal" => {
            require_only(obj, &["worktreeRoot", "relPath", "appId", "distro"])?;
            if !bounded_text(obj.get("worktreeRoot"), 1, 1024)
                || obj
                    .get("worktreeRoot")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.contains('\0'))
            {
                return Err(durable_rejected());
            }
            if !optional_relative_worktree_path(obj.get("relPath")) {
                return Err(durable_rejected());
            }
            if let Some(app_id) = obj.get("appId") {
                match app_id.as_str() {
                    Some(
                        "vscode" | "vscode-insiders" | "cursor" | "windsurf" | "antigravity"
                        | "zed" | "visualstudio" | "rider" | "webstorm" | "idea" | "pycharm"
                        | "goland" | "sublime" | "notepadpp" | "notepad" | "file-explorer"
                        | "files-app" | "dopus" | "onecommander" | "totalcmd" | "windows-terminal"
                        | "pwsh" | "iterm" | "terminal-app",
                    ) => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if let Some(distro) = obj.get("distro") {
                if !bounded_text(Some(distro), 1, 64)
                    || distro.as_str().is_none_or(|s| s.contains('\0'))
                {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "parallel.fanout" => {
            require_only(
                obj,
                &[
                    "repoPath",
                    "baseBranch",
                    "baseOid",
                    "promptSummary",
                    "candidateRoutes",
                ],
            )?;
            if !bounded_text(obj.get("repoPath"), 1, 1024)
                || !bounded_text(obj.get("baseBranch"), 1, 128)
                || !bounded_text(obj.get("baseOid"), 1, 64)
                || !bounded_text(obj.get("promptSummary"), 1, 1024)
            {
                return Err(durable_rejected());
            }
            let Some(routes) = obj.get("candidateRoutes").and_then(Value::as_array) else {
                return Err(durable_rejected());
            };
            if routes.is_empty() || routes.len() > 6 {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "parallel.candidate.record" => {
            require_only(
                obj,
                &[
                    "candidateId",
                    "status",
                    "patchHash",
                    "indexVersion",
                    "changedFiles",
                    "testPassed",
                    "testSummary",
                ],
            )?;
            if !bounded_text(obj.get("candidateId"), 1, 128)
                || !bounded_text(obj.get("status"), 1, 32)
                || obj.get("changedFiles").and_then(Value::as_array).is_none()
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "walkthrough.generate" => {
            require_only(
                obj,
                &[
                    "runId",
                    "candidateId",
                    "hunks",
                    "currentPatchHash",
                    "currentIndexVersion",
                ],
            )?;
            if !bounded_text(obj.get("runId"), 1, 128)
                || !bounded_text(obj.get("candidateId"), 1, 128)
                || !bounded_text(obj.get("currentPatchHash"), 64, 64)
                || !bounded_text(obj.get("currentIndexVersion"), 64, 64)
                || obj
                    .get("hunks")
                    .and_then(Value::as_array)
                    .is_none_or(|a| a.is_empty() || a.len() > 64)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "fusion.start" => {
            require_only(obj, &["runId", "candidateIds"])?;
            if !bounded_text(obj.get("runId"), 1, 128)
                || obj
                    .get("candidateIds")
                    .and_then(Value::as_array)
                    .is_none_or(|a| a.is_empty() || a.len() > 6)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "fusion.resolve" => {
            require_only(obj, &["fusionId", "resolutions", "runChecks"])?;
            if !bounded_text(obj.get("fusionId"), 1, 128)
                || obj.get("resolutions").and_then(Value::as_object).is_none()
            {
                return Err(durable_rejected());
            }
            if let Some(rc) = obj.get("runChecks") {
                if !matches!(rc, Value::Bool(_)) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "forge.grant.upsert" => {
            require_only(
                obj,
                &[
                    "grantId",
                    "provider",
                    "host",
                    "ownerRepo",
                    "accountAlias",
                    "allowedActions",
                    "active",
                ],
            )?;
            if !bounded_text(obj.get("grantId"), 1, 128)
                || !bounded_text(obj.get("host"), 1, 128)
                || !bounded_text(obj.get("ownerRepo"), 1, 128)
                || !bounded_text(obj.get("accountAlias"), 1, 80)
                || obj
                    .get("allowedActions")
                    .and_then(Value::as_array)
                    .is_none_or(|a| a.is_empty() || a.len() > 3)
                || !matches!(obj.get("active"), Some(Value::Bool(_)))
            {
                return Err(durable_rejected());
            }
            match require_str(obj, "provider")? {
                "github" | "gitlab" => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "forge.action.run" => {
            require_only(
                obj,
                &[
                    "provider",
                    "host",
                    "ownerRepo",
                    "accountAlias",
                    "action",
                    "kind",
                    "resourceNumber",
                    "note",
                ],
            )?;
            if !bounded_text(obj.get("host"), 1, 128)
                || !bounded_text(obj.get("ownerRepo"), 1, 128)
                || !bounded_text(obj.get("accountAlias"), 1, 80)
                || as_nonnegative_int(obj.get("resourceNumber")).is_none_or(|n| n == 0)
            {
                return Err(durable_rejected());
            }
            match require_str(obj, "provider")? {
                "github" | "gitlab" => {}
                _ => return Err(durable_rejected()),
            }
            match require_str(obj, "action")? {
                "attach_read" | "comment" | "create_pr" => {}
                _ => return Err(durable_rejected()),
            }
            match require_str(obj, "kind")? {
                "issue" | "pr" | "mr" => Ok(()),
                _ => Err(durable_rejected()),
            }
        }
        "provider.upsert" => {
            require_only(
                obj,
                &[
                    "providerId",
                    "displayName",
                    "apiStyle",
                    "useWith",
                    "useWiths",
                    "baseUrl",
                    "models",
                    "modelsEndpoint",
                    "compatibility",
                    "accessMode",
                    "accountAlias",
                    "enabled",
                ],
            )?;
            let mut openrouter = false;
            if let Some(pid) = obj.get("providerId") {
                let pid = pid.as_str().ok_or_else(durable_rejected)?;
                openrouter = pid == "openrouter";
                if !openrouter && (!pid.starts_with("custom:") || !is_identifier(pid)) {
                    return Err(durable_rejected());
                }
            }
            if !bounded_text(obj.get("displayName"), 1, 80)
                || !bounded_text(obj.get("baseUrl"), 8, 256)
            {
                return Err(durable_rejected());
            }
            if obj.contains_key("accountAlias") && !bounded_text(obj.get("accountAlias"), 1, 80) {
                return Err(durable_rejected());
            }
            match require_str(obj, "apiStyle")? {
                "openai" | "anthropic" => {}
                _ => return Err(durable_rejected()),
            }
            if !is_identifier(require_str(obj, "useWith")?) {
                return Err(durable_rejected());
            }
            if let Some(use_withs) = obj.get("useWiths") {
                let arr = use_withs.as_array().ok_or_else(durable_rejected)?;
                if arr.is_empty() || arr.len() > 32 {
                    return Err(durable_rejected());
                }
                for item in arr {
                    if !item.as_str().is_some_and(is_identifier) {
                        return Err(durable_rejected());
                    }
                }
            }
            let models = obj
                .get("models")
                .and_then(Value::as_array)
                .ok_or_else(durable_rejected)?;
            if (!openrouter && models.is_empty()) || models.len() > 256 {
                return Err(durable_rejected());
            }
            for model in models {
                let m = model.as_object().ok_or_else(durable_rejected)?;
                validate_endpoint_model_obj(m)?;
            }
            if obj.contains_key("compatibility") {
                match require_str(obj, "compatibility")? {
                    "openai-compatible" | "anthropic-compatible" => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if obj.contains_key("accessMode") {
                match require_str(obj, "accessMode")? {
                    "api_key" | "local" => {}
                    _ => return Err(durable_rejected()),
                }
            }
            if obj.contains_key("modelsEndpoint")
                && !bounded_text(obj.get("modelsEndpoint"), 1, 128)
            {
                return Err(durable_rejected());
            }
            if let Some(enabled) = obj.get("enabled") {
                if !matches!(enabled, Value::Bool(_)) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "provider.enable" => {
            require_only(obj, &["providerId", "enabled"])?;
            if !bounded_text(obj.get("providerId"), 1, 64)
                || !matches!(obj.get("enabled"), Some(Value::Bool(_)))
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "provider.bindings.set" => {
            require_only(obj, &["providerId", "useWiths"])?;
            if !bounded_text(obj.get("providerId"), 1, 64) {
                return Err(durable_rejected());
            }
            let arr = obj
                .get("useWiths")
                .and_then(Value::as_array)
                .ok_or_else(durable_rejected)?;
            if arr.is_empty() || arr.len() > 32 {
                return Err(durable_rejected());
            }
            for item in arr {
                if !item.as_str().is_some_and(is_identifier) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "provider.models.probe" => {
            require_only(obj, &["baseUrl", "apiStyle", "providerId"])?;
            if !bounded_text(obj.get("baseUrl"), 8, 256) {
                return Err(durable_rejected());
            }
            match require_str(obj, "apiStyle")? {
                "openai" | "anthropic" => {}
                _ => return Err(durable_rejected()),
            }
            if obj.contains_key("providerId") && !bounded_text(obj.get("providerId"), 1, 64) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "provider.model.add" => {
            require_only(
                obj,
                &[
                    "providerId",
                    "modelId",
                    "displayName",
                    "contextWindow",
                    "maxOutputTokens",
                    "reasoningLevels",
                    "inputModalities",
                    "outputModalities",
                    "imageGeneration",
                    "toolCalls",
                    "uiTier",
                ],
            )?;
            if !bounded_text(obj.get("providerId"), 1, 64) {
                return Err(durable_rejected());
            }
            validate_endpoint_model_fields(obj)?;
            Ok(())
        }
        "provider.model.remove" => {
            require_only(obj, &["providerId", "modelId"])?;
            if !bounded_text(obj.get("providerId"), 1, 64)
                || !is_model_id(require_str(obj, "modelId")?)
            {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "provider.test" => {
            require_only(obj, &["providerId", "modelId"])?;
            if !is_identifier(require_str(obj, "providerId")?) {
                return Err(durable_rejected());
            }
            if let Some(model) = obj.get("modelId") {
                if !model.as_str().is_some_and(is_model_id) {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "provider.delete" => {
            require_only(obj, &["providerId"])?;
            let pid = require_str(obj, "providerId")?;
            if !pid.starts_with("custom:") || !is_identifier(pid) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "provider.models.fetch" => {
            require_only(obj, &["providerId"])?;
            if !is_identifier(require_str(obj, "providerId")?) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        "provider.model.update" => {
            require_only(obj, &["routeId", "hidden", "favorite", "lastUsedAt"])?;
            if !bounded_text(obj.get("routeId"), 1, 192) {
                return Err(durable_rejected());
            }
            if let Some(h) = obj.get("hidden") {
                if !matches!(h, Value::Bool(_)) {
                    return Err(durable_rejected());
                }
            }
            if let Some(f) = obj.get("favorite") {
                if !matches!(f, Value::Bool(_)) {
                    return Err(durable_rejected());
                }
            }
            if let Some(lu) = obj.get("lastUsedAt") {
                if !lu.is_null() && as_nonnegative_int(Some(lu)).is_none() {
                    return Err(durable_rejected());
                }
            }
            Ok(())
        }
        "ui_interaction_submit" => validate_ui_interaction_submit(obj),
        // Reply types are produced by the engine; the shell validates their
        // envelope only. Full reply payload validation is done on the TS side.
        "thread.accepted"
        | "thread.snapshot"
        | "checklist.stale"
        | "turn.display"
        | "thread.list.result"
        | "thread.filter.result"
        | "search.result"
        | "message.parts.result"
        | "attachment.result"
        | "checklist.result"
        | "turn.split.result"
        | "blob.put.result"
        | "blob.get.result"
        | "direct.route.status"
        | "harness.list.result"
        | "harness.switched"
        | "thread.worktree.result"
        | "approval.list.result"
        | "approval.resolved"
        | "project.list.result"
        | "explorer.list.result"
        | "explorer.read.result"
        | "git.status.result"
        | "git.diff.result"
        | "git.mutation.result"
        | "git.log.result"
        | "git.blame.result"
        | "git.branches.result"
        | "terminal.opened"
        | "terminal.output"
        | "terminal.ack"
        | "terminal.profiles.result"
        | "workspace.apps.list.result"
        | "workspace.openExternal.result"
        | "provider.roster"
        | "provider.upsert.result"
        | "provider.enable.result"
        | "provider.bindings.set.result"
        | "provider.delete.result"
        | "provider.models.fetch.result"
        | "provider.models.probe.result"
        | "provider.model.add.result"
        | "provider.model.remove.result"
        | "provider.model.update.result"
        | "provider.test.result"
        | "harness.probe.result"
        | "parallel.list.result"
        | "parallel.fanout.result"
        | "parallel.candidate.result"
        | "walkthrough.result"
        | "fusion.result"
        | "forge.grant.result"
        | "forge.action.result"
        | "ui_spec_patch"
        | "ui_action_result"
        | "turn.rewind.result"
        | "turn.rewind.symbol.result"
        | "checkpoint.list.result"
        | "queue.items"
        | "queue.updated"
        | "subagent.update"
        | "subagent.list.result"
        | "subagent.abort.result"
        | "subagent.spawn.result"
        | "genui.bridge.result"
        | "subagents.settings.result"
        | "subagent.dispatch.result"
        | "subagents.repoAgents.scan.result"
        | "usage.settings.result"
        | "project.settings.result" => Ok(()),
        _ => Err(durable_rejected()),
    }
}

/// Mirror of the TS `project.settings.set` payload: strict `{ rootPath, autoVerify }` where
/// `autoVerify` is the strict `AutoVerifyConfigSchema` (`enabled: bool`, single-line `command` of at
/// most 1024 chars, `maxRetries` 0..=5, `timeoutMs` 5_000..=1_800_000).
fn validate_project_settings_set(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ProtocolError> {
    require_only(obj, &["rootPath", "autoVerify"])?;
    if !bounded_text(obj.get("rootPath"), 1, 1024) {
        return Err(durable_rejected());
    }
    let cfg = obj
        .get("autoVerify")
        .and_then(Value::as_object)
        .ok_or_else(durable_rejected)?;
    require_only(cfg, &["enabled", "command", "maxRetries", "timeoutMs"])?;
    if !cfg.get("enabled").is_some_and(Value::is_boolean) {
        return Err(durable_rejected());
    }
    let command = cfg
        .get("command")
        .and_then(Value::as_str)
        .ok_or_else(durable_rejected)?;
    if command.chars().count() > 1024
        || command.contains('\r')
        || command.contains('\n')
        || command.contains('\0')
    {
        return Err(durable_rejected());
    }
    match as_nonnegative_int(cfg.get("maxRetries")) {
        Some(n) if n <= 5 => {}
        _ => return Err(durable_rejected()),
    }
    match as_nonnegative_int(cfg.get("timeoutMs")) {
        Some(n) if (5_000..=1_800_000).contains(&n) => {}
        _ => return Err(durable_rejected()),
    }
    Ok(())
}

/// Mirror of the TS `usageRailSettingsSchema`: strict `{ version?: 1, order?: string[], hidden?: string[] }`
/// with at most 64 ids per list, each non-blank, NUL-free and at most 128 chars. It carries user
/// preferences only (meter order/visibility), never quota values.
fn validate_usage_settings_set(obj: &serde_json::Map<String, Value>) -> Result<(), ProtocolError> {
    const MAX_IDS: usize = 64;
    const MAX_ID_LEN: usize = 128;
    require_only(obj, &["settings"])?;
    let settings = obj
        .get("settings")
        .and_then(Value::as_object)
        .ok_or_else(durable_rejected)?;
    require_only(settings, &["version", "order", "hidden"])?;
    if let Some(version) = settings.get("version") {
        if version.as_i64() != Some(1) {
            return Err(durable_rejected());
        }
    }
    for key in ["order", "hidden"] {
        let Some(list) = settings.get(key) else {
            continue;
        };
        let ids = list.as_array().ok_or_else(durable_rejected)?;
        if ids.len() > MAX_IDS {
            return Err(durable_rejected());
        }
        for id in ids {
            let s = id.as_str().ok_or_else(durable_rejected)?;
            // Zod v4 `.max(128)` counts Unicode code points, so the mirror counts chars too
            // (a UTF-16-unit count would reject 65 astral chars that the engine accepts).
            let len = s.chars().count();
            if len == 0 || len > MAX_ID_LEN || s.trim().is_empty() || s.contains('\0') {
                return Err(durable_rejected());
            }
        }
    }
    Ok(())
}

fn validate_subagents_settings_set(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ProtocolError> {
    require_only(obj, &["settings"])?;
    let settings = obj
        .get("settings")
        .and_then(Value::as_object)
        .ok_or_else(durable_rejected)?;
    // Mirror of the TS `subagentOrchestrationSettingsSchema`: one persisted `enableSubagents`
    // toggle and a `1..=4` concurrency cap (`allowSwarm` was removed and is rejected as an unknown
    // key). The pre-rename `enabled` key is still accepted on input (legacy SQLite rows / old UI
    // builds); at least one must be present and boolean, and a present one that is not a boolean
    // is rejected.
    require_only(
        settings,
        &["enableSubagents", "enabled", "maxConcurrency", "profiles"],
    )?;
    let has_enable = settings.get("enableSubagents");
    let has_legacy = settings.get("enabled");
    if has_enable.is_none() && has_legacy.is_none() {
        return Err(durable_rejected());
    }
    for toggle in [has_enable, has_legacy].into_iter().flatten() {
        if !matches!(toggle, Value::Bool(_)) {
            return Err(durable_rejected());
        }
    }
    match as_nonnegative_int(settings.get("maxConcurrency")) {
        Some(n) if (1..=4).contains(&n) => {}
        _ => return Err(durable_rejected()),
    }
    let profiles = settings
        .get("profiles")
        .and_then(Value::as_array)
        .ok_or_else(durable_rejected)?;
    if profiles.is_empty() || profiles.len() > 16 {
        return Err(durable_rejected());
    }
    // Mirror of the TS `subagentOrchestrationSettingsSchema` refine: profile ids are unique
    // (SQLite keys `subagent_profiles` by id and would silently keep only the last duplicate).
    let mut seen_ids: Vec<&str> = Vec::with_capacity(profiles.len());
    for entry in profiles {
        let p = entry.as_object().ok_or_else(durable_rejected)?;
        if let Some(id) = p.get("id").and_then(Value::as_str) {
            if seen_ids.contains(&id) {
                return Err(durable_rejected());
            }
            seen_ids.push(id);
        }
        validate_subagent_profile(p)?;
    }
    Ok(())
}

/// Per-profile contract of `subagentProfileSchema`, shared by `subagents.settings.set` and
/// `subagents.repoAgents.import`. Duplicate-id checks stay with the callers because the two frames
/// scope them differently.
fn validate_subagent_profile(p: &serde_json::Map<String, Value>) -> Result<(), ProtocolError> {
    require_only(
        p,
        &[
            "id",
            "name",
            "role",
            "roleKind",
            "modelTier",
            "sandboxPolicy",
            "approvalMode",
            "harnessId",
            "providerId",
            "modelId",
            "reasoningEffort",
            "workspaceMode",
            "maxTurns",
            // Repo agent imports add these three optional keys.
            "hooks",
            "instructions",
            "sourcePath",
            "fallbackModels",
            // Per-profile on/off switch (absent = on), appearance, and per-tool permission overrides.
            "enabled",
            "icon",
            "color",
            "toolPolicies",
        ],
    )?;
    if !bounded_chars(p.get("id"), 1, 64)
        || !bounded_chars(p.get("name"), 1, 80)
        || !bounded_chars(p.get("role"), 1, 280)
        || !bounded_chars(p.get("harnessId"), 1, 64)
        || !bounded_chars(p.get("providerId"), 1, 64)
        || !bounded_chars(p.get("modelId"), 1, 128)
    {
        return Err(durable_rejected());
    }
    if let Some(rk) = p.get("roleKind") {
        if !matches!(
            rk.as_str(),
            Some("explore" | "verify" | "implement" | "review")
        ) {
            return Err(durable_rejected());
        }
    }
    if let Some(mt) = p.get("modelTier") {
        if !matches!(mt.as_str(), Some("lightweight" | "flagship")) {
            return Err(durable_rejected());
        }
    }
    if let Some(sp) = p.get("sandboxPolicy") {
        if !matches!(sp.as_str(), Some("read-only" | "workspace" | "full-access")) {
            return Err(durable_rejected());
        }
    }
    if let Some(am) = p.get("approvalMode") {
        if !matches!(am.as_str(), Some("on-request" | "auto")) {
            return Err(durable_rejected());
        }
    }
    if !matches!(
        p.get("reasoningEffort").and_then(Value::as_str),
        Some("default" | "low" | "medium" | "high" | "xhigh" | "max")
    ) {
        return Err(durable_rejected());
    }
    if !matches!(
        p.get("workspaceMode").and_then(Value::as_str),
        Some("inherit" | "worktree" | "read_only")
    ) {
        return Err(durable_rejected());
    }
    match as_nonnegative_int(p.get("maxTurns")) {
        Some(n) if (1..=100).contains(&n) => {}
        _ => return Err(durable_rejected()),
    }
    if let Some(instructions) = p.get("instructions") {
        // Zod `.max(8000)` counts characters, matching the TS schema.
        match instructions.as_str() {
            Some(s) if s.chars().count() <= 8_000 => {}
            _ => return Err(durable_rejected()),
        }
    }
    if p.get("sourcePath").is_some() && !bounded_chars(p.get("sourcePath"), 1, 512) {
        return Err(durable_rejected());
    }
    if let Some(enabled) = p.get("enabled") {
        if !matches!(enabled, Value::Bool(_)) {
            return Err(durable_rejected());
        }
    }
    if let Some(icon) = p.get("icon") {
        if !matches!(
            icon.as_str(),
            Some(
                "compass"
                    | "code"
                    | "pr"
                    | "checks"
                    | "bot"
                    | "shield"
                    | "sparkles"
                    | "terminal"
                    | "bug"
                    | "database"
                    | "layers"
                    | "globe"
            )
        ) {
            return Err(durable_rejected());
        }
    }
    if let Some(color) = p.get("color") {
        if !matches!(
            color.as_str(),
            Some("honey" | "sky" | "emerald" | "violet" | "coral" | "amber" | "rose" | "slate")
        ) {
            return Err(durable_rejected());
        }
    }
    if let Some(tool_policies) = p.get("toolPolicies") {
        let map = tool_policies.as_object().ok_or_else(durable_rejected)?;
        if map.len() > 128 {
            return Err(durable_rejected());
        }
        for (tool, policy) in map {
            let len = tool.chars().count();
            if len == 0 || len > 128 {
                return Err(durable_rejected());
            }
            if !matches!(policy.as_str(), Some("inherit" | "allow" | "ask" | "deny")) {
                return Err(durable_rejected());
            }
        }
    }
    if let Some(hooks) = p.get("hooks") {
        let rules = hooks.as_array().ok_or_else(durable_rejected)?;
        if rules.len() > 16 {
            return Err(durable_rejected());
        }
        for rule in rules {
            validate_agent_hook_rule(rule)?;
        }
    }
    if let Some(fallbacks) = p.get("fallbackModels") {
        let refs = fallbacks.as_array().ok_or_else(durable_rejected)?;
        if refs.len() > 4 {
            return Err(durable_rejected());
        }
        for model_ref in refs {
            validate_subagent_model_ref(model_ref)?;
        }
    }
    Ok(())
}

/// Mirror of the TS `subagentModelRefSchema`: strict `{ harnessId, providerId, modelId,
/// reasoningEffort? }` strings bounded `1..=64`, `1..=64`, `1..=128`, with `reasoningEffort` an
/// optional member of the six-value enum. The `fallbackModels` array cap (`4`) lives with the
/// profile, since the schema object itself is reused unbounded elsewhere.
fn validate_subagent_model_ref(model_ref: &Value) -> Result<(), ProtocolError> {
    let obj = model_ref.as_object().ok_or_else(durable_rejected)?;
    require_only(
        obj,
        &["harnessId", "providerId", "modelId", "reasoningEffort"],
    )?;
    if !bounded_chars(obj.get("harnessId"), 1, 64)
        || !bounded_chars(obj.get("providerId"), 1, 64)
        || !bounded_chars(obj.get("modelId"), 1, 128)
    {
        return Err(durable_rejected());
    }
    if let Some(effort) = obj.get("reasoningEffort") {
        if !matches!(
            effort.as_str(),
            Some("default" | "low" | "medium" | "high" | "xhigh" | "max")
        ) {
            return Err(durable_rejected());
        }
    }
    Ok(())
}

/// Mirror of the TS `agentHookRuleSchema`: strict `{ event, matcher?, action, command?, timeoutMs? }`
/// where `command` is required for every action except `block`.
fn validate_agent_hook_rule(rule: &Value) -> Result<(), ProtocolError> {
    let obj = rule.as_object().ok_or_else(durable_rejected)?;
    require_only(obj, &["event", "matcher", "action", "command", "timeoutMs"])?;
    if !matches!(
        obj.get("event").and_then(Value::as_str),
        Some("onBeforeToolCall" | "onFileMutated" | "onTurnCompleted")
    ) {
        return Err(durable_rejected());
    }
    if !matches!(
        obj.get("action").and_then(Value::as_str),
        Some("block" | "auto-fix" | "command")
    ) {
        return Err(durable_rejected());
    }
    if obj.get("matcher").is_some() && !bounded_chars(obj.get("matcher"), 1, 256) {
        return Err(durable_rejected());
    }
    if obj.get("command").is_some() && !bounded_chars(obj.get("command"), 1, 1024) {
        return Err(durable_rejected());
    }
    if !matches!(obj.get("action").and_then(Value::as_str), Some("block"))
        && !bounded_chars(obj.get("command"), 1, 1024)
    {
        return Err(durable_rejected());
    }
    if let Some(timeout) = obj.get("timeoutMs") {
        match as_nonnegative_int(Some(timeout)) {
            Some(n) if (100..=600_000).contains(&n) => {}
            _ => return Err(durable_rejected()),
        }
    }
    Ok(())
}

/// Mirrors `hasWorktreeRelativeShape` (`packages/shared/src/worktree-path.ts`) plus the 1–1024
/// byte bound: non-blank, no NUL, no leading `/` or `\`, no drive prefix, no `..` segment.
fn is_relative_worktree_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 1024 || path.trim().is_empty() || path.contains('\0') {
        return false;
    }
    if path.starts_with('/') || path.starts_with('\\') {
        return false;
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    !path.split(['/', '\\']).any(|seg| seg == "..")
}

/// Optional worktree-relative path field: absent or `""` (the worktree root), else
/// `is_relative_worktree_path`.
fn optional_relative_worktree_path(val: Option<&Value>) -> bool {
    match val {
        None => true,
        Some(v) => v
            .as_str()
            .is_some_and(|s| s.is_empty() || is_relative_worktree_path(s)),
    }
}

fn validate_modality_list(val: Option<&Value>) -> Result<(), ProtocolError> {
    if let Some(v) = val {
        let arr = v.as_array().ok_or_else(durable_rejected)?;
        if arr.len() > 8 {
            return Err(durable_rejected());
        }
        for item in arr {
            match item.as_str() {
                Some("text" | "image" | "audio" | "video" | "pdf") => {}
                _ => return Err(durable_rejected()),
            }
        }
    }
    Ok(())
}

fn validate_endpoint_model_fields(m: &serde_json::Map<String, Value>) -> Result<(), ProtocolError> {
    if !is_model_id(require_str(m, "modelId")?) {
        return Err(durable_rejected());
    }
    if m.contains_key("displayName") && !bounded_text(m.get("displayName"), 1, 128) {
        return Err(durable_rejected());
    }
    for key in ["contextWindow", "maxOutputTokens"] {
        if let Some(v) = m.get(key) {
            if !v.is_null() {
                let n = v.as_i64().ok_or_else(durable_rejected)?;
                if n <= 0 {
                    return Err(durable_rejected());
                }
            }
        }
    }
    if let Some(levels) = m.get("reasoningLevels") {
        let arr = levels.as_array().ok_or_else(durable_rejected)?;
        if arr.len() > 16 {
            return Err(durable_rejected());
        }
        for item in arr {
            if !bounded_text(Some(item), 1, 32) {
                return Err(durable_rejected());
            }
        }
    }
    validate_modality_list(m.get("inputModalities"))?;
    validate_modality_list(m.get("outputModalities"))?;
    for key in ["imageGeneration", "toolCalls"] {
        if let Some(v) = m.get(key) {
            if !matches!(v, Value::Bool(_)) {
                return Err(durable_rejected());
            }
        }
    }
    if let Some(tier) = m.get("uiTier") {
        if !matches!(
            tier.as_str(),
            Some("frontier-spec" | "guided-tools" | "markdown-only")
        ) {
            return Err(durable_rejected());
        }
    }
    Ok(())
}

fn is_unsafe_genui_name(name: &str) -> bool {
    if matches!(name, "__proto__" | "prototype" | "constructor") {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    if matches!(lower.as_str(), "key" | "token" | "ephemeralvalue") {
        return true;
    }
    const BANNED: [&str; 13] = [
        "secret",
        "password",
        "passwd",
        "apikey",
        "api_key",
        "authorization",
        "credential",
        "cookie",
        "bearer",
        "accesstoken",
        "refreshtoken",
        "sessiontoken",
        "privatekey",
    ];
    BANNED.iter().any(|needle| lower.contains(needle))
}

fn is_safe_genui_pointer(path: &str) -> bool {
    if path.len() > 1024 {
        return false;
    }
    if path.is_empty() {
        return true;
    }
    if !path.starts_with('/') {
        return false;
    }
    let bytes = path.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'~' && !matches!(bytes.get(i + 1), Some(b'0' | b'1')) {
            return false;
        }
    }
    for segment in path[1..].split('/') {
        let decoded = segment.replace("~1", "/").replace("~0", "~");
        if is_unsafe_genui_name(&decoded) {
            return false;
        }
    }
    true
}

fn validate_safe_genui_json_node(
    value: &Value,
    depth: usize,
    nodes: &mut usize,
) -> Result<(), ProtocolError> {
    *nodes += 1;
    if *nodes > 4096 || depth > 8 {
        return Err(durable_rejected());
    }
    match value {
        Value::Null | Value::Bool(_) => Ok(()),
        Value::Number(n) => {
            if n.as_f64().is_some_and(f64::is_finite) {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        Value::String(s) => {
            if s.len() <= 65_536 {
                Ok(())
            } else {
                Err(durable_rejected())
            }
        }
        Value::Array(items) => {
            if items.len() > 4096 {
                return Err(durable_rejected());
            }
            for item in items {
                validate_safe_genui_json_node(item, depth + 1, nodes)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (k, v) in map {
                if is_unsafe_genui_name(k) {
                    return Err(durable_rejected());
                }
                validate_safe_genui_json_node(v, depth + 1, nodes)?;
            }
            Ok(())
        }
    }
}

fn validate_safe_genui_json(value: &Value) -> Result<(), ProtocolError> {
    let mut nodes = 0usize;
    validate_safe_genui_json_node(value, 0, &mut nodes)?;
    let serialized = serde_json::to_string(value).map_err(|_| durable_rejected())?;
    if serialized.len() > 65_536 {
        return Err(durable_rejected());
    }
    Ok(())
}

fn validate_genui_patch(patch: &Value) -> Result<(), ProtocolError> {
    let obj = patch.as_object().ok_or_else(durable_rejected)?;
    let op = require_str(obj, "op")?;
    let path = require_str(obj, "path")?;
    if !is_safe_genui_pointer(path) {
        return Err(durable_rejected());
    }
    match op {
        "add" | "replace" | "test" => {
            require_only(obj, &["op", "path", "value"])?;
            let val = obj.get("value").ok_or_else(durable_rejected)?;
            validate_safe_genui_json(val)
        }
        "remove" => {
            require_only(obj, &["op", "path"])?;
            Ok(())
        }
        "move" | "copy" => {
            require_only(obj, &["op", "path", "from"])?;
            let from = require_str(obj, "from")?;
            if !is_safe_genui_pointer(from) {
                return Err(durable_rejected());
            }
            Ok(())
        }
        _ => Err(durable_rejected()),
    }
}

fn validate_ui_interaction_submit(
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ProtocolError> {
    require_only(
        obj,
        &["threadId", "turnId", "blockId", "actionId", "interaction"],
    )?;
    require_uuid(obj, "threadId")?;
    require_uuid(obj, "turnId")?;
    if !bounded_text(obj.get("blockId"), 1, 128) || !bounded_text(obj.get("actionId"), 1, 64) {
        return Err(durable_rejected());
    }
    let interaction = obj
        .get("interaction")
        .and_then(Value::as_object)
        .ok_or_else(durable_rejected)?;
    match require_str(interaction, "kind")? {
        "submit" => {
            require_only(interaction, &["kind", "value"])?;
            let val = interaction.get("value").ok_or_else(durable_rejected)?;
            validate_safe_genui_json(val)?;
        }
        "local" => {
            require_only(interaction, &["kind", "patches"])?;
            let patches = interaction
                .get("patches")
                .and_then(Value::as_array)
                .ok_or_else(durable_rejected)?;
            if patches.len() > 128 {
                return Err(durable_rejected());
            }
            for p in patches {
                validate_genui_patch(p)?;
            }
        }
        _ => return Err(durable_rejected()),
    }
    validate_safe_genui_json(&Value::Object(obj.clone()))
}

fn validate_endpoint_model_obj(m: &serde_json::Map<String, Value>) -> Result<(), ProtocolError> {
    require_only(
        m,
        &[
            "modelId",
            "displayName",
            "contextWindow",
            "maxOutputTokens",
            "reasoningLevels",
            "inputModalities",
            "outputModalities",
            "imageGeneration",
            "toolCalls",
            "uiTier",
        ],
    )?;
    validate_endpoint_model_fields(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        protocol_version: i64,
        message_types: Vec<String>,
        cases: Vec<Case>,
    }

    // The fixture's `expect` field is for the TypeScript side; serde ignores it here.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        name: String,
        raw: String,
        expect_envelope: String,
    }

    const FIXTURE: &str = include_str!("../../packages/shared/fixtures/protocol-v1.json");

    fn fixture() -> Fixture {
        serde_json::from_str(FIXTURE).expect("compat fixture must parse")
    }

    #[test]
    fn version_and_types_match_fixture() {
        let f = fixture();
        assert_eq!(PROTOCOL_VERSION, f.protocol_version);
        let mut ours: Vec<&str> = MESSAGE_TYPES.to_vec();
        let mut theirs: Vec<&str> = f.message_types.iter().map(String::as_str).collect();
        ours.sort_unstable();
        theirs.sort_unstable();
        assert_eq!(ours, theirs);
    }

    #[test]
    fn fixture_cases_match_expected_envelope_outcome() {
        for case in fixture().cases {
            let got = match parse_envelope(&case.raw) {
                Ok(_) => "ok",
                Err(err) => err.code(),
            };
            assert_eq!(got, case.expect_envelope, "case {}", case.name);
        }
    }

    #[test]
    fn valid_envelope_exposes_fields() {
        let env =
            parse_envelope(r#"{"v":1,"id":"m1","type":"hello","payload":{"client":"shell"}}"#)
                .expect("valid envelope");
        assert_eq!(env.v, 1);
        assert_eq!(env.id, "m1");
        assert_eq!(env.kind, "hello");
        assert_eq!(env.payload["client"], "shell");
    }

    #[test]
    fn unsupported_version_reports_received_version() {
        let err = parse_envelope(r#"{"v":7,"id":"m1","type":"abort.all","payload":{}}"#)
            .expect_err("version 7 must be rejected");
        assert_eq!(err, ProtocolError::UnsupportedVersion(7));
        assert_eq!(err.code(), "unsupported_version");
        assert_eq!(err.to_string(), "unsupported protocol version 7");
    }

    #[test]
    fn malformed_display_has_prefix() {
        let err = parse_envelope("[]").expect_err("array must be rejected");
        assert!(err.to_string().starts_with("malformed message: "));
    }

    #[test]
    fn durable_types_are_accepted_by_the_envelope_validator() {
        for kind in [
            "thread.create",
            "thread.open",
            "thread.send",
            "turn.stop",
            "turn.retry",
            "checklist.toggle",
            "turn.display.get",
            "thread.accepted",
            "thread.snapshot",
            "checklist.stale",
            "turn.display",
        ] {
            let raw = format!("{{\"v\":1,\"id\":\"m1\",\"type\":\"{kind}\",\"payload\":{{}}}}");
            parse_envelope(&raw).unwrap_or_else(|e| panic!("{kind} must be a known type: {e}"));
        }
    }

    #[test]
    fn canonical_cursor_rules() {
        assert!(is_canonical_cursor("0"));
        assert!(is_canonical_cursor("9007199254740993"));
        assert!(is_canonical_cursor("9223372036854775807"));
        assert!(!is_canonical_cursor("01"));
        assert!(!is_canonical_cursor("-1"));
        assert!(!is_canonical_cursor("+1"));
        assert!(!is_canonical_cursor("1e3"));
        assert!(!is_canonical_cursor("9223372036854775808"));
    }

    #[test]
    fn durable_request_validation_rejects_credentials_with_a_fixed_diagnostic() {
        let payload: Value = serde_json::from_str(
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","prompt":"x","presetId":"builder","route":"fake","apiKey":"SECRET_VALUE"}"#,
        )
        .unwrap();
        let err = validate_durable_request("thread.send", &payload).expect_err("must reject");
        assert_eq!(err.code(), "malformed");
        assert_eq!(
            err.to_string(),
            format!("malformed message: {DURABLE_REJECTED}")
        );
        assert!(!err.to_string().contains("SECRET_VALUE"));
        assert!(!err.to_string().contains("apiKey"));
    }

    #[test]
    fn durable_request_validation_accepts_valid_frames_and_rejects_bad_bounds() {
        let good: Value = serde_json::from_str(
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","prompt":"hello","presetId":"builder","route":"fake"}"#,
        )
        .unwrap();
        assert!(validate_durable_request("thread.send", &good).is_ok());
        let bad: Value = serde_json::from_str(
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","prompt":"hello","presetId":"builder","route":"fake","limit":17}"#,
        )
        .unwrap();
        assert!(validate_durable_request("thread.send", &bad).is_err());
    }

    #[test]
    fn provider_upsert_allows_openrouter_but_not_other_builtins() {
        let draft = serde_json::json!({
            "providerId": "openrouter",
            "displayName": "OpenRouter",
            "apiStyle": "openai",
            "useWith": "direct",
            "baseUrl": "https://openrouter.ai/api/v1",
            "models": [],
        });
        assert!(validate_durable_request("provider.upsert", &draft).is_ok());
        for id in ["openai", "custom:example"] {
            let mut invalid = draft.clone();
            invalid["providerId"] = serde_json::json!(id);
            assert!(validate_durable_request("provider.upsert", &invalid).is_err());
        }
    }

    #[test]
    fn thread_send_accepts_and_validates_model_effort_permission() {
        let base = r#""threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","prompt":"hi","presetId":"builder","route":"openrouter""#;
        accepts(
            "thread.send",
            &format!(
                r#"{{{base},"modelId":"anthropic/claude-sonnet-4.5:beta","effort":"xhigh","permission":"read_only"}}"#
            ),
        );
        for effort in ["default", "low", "medium", "high", "xhigh", "max"] {
            accepts("thread.send", &format!(r#"{{{base},"effort":"{effort}"}}"#));
        }
        for permission in ["full", "ask", "read_only"] {
            accepts(
                "thread.send",
                &format!(r#"{{{base},"permission":"{permission}"}}"#),
            );
        }
        accepts(
            "thread.send",
            &format!(r#"{{{base},"modelId":"{}"}}"#, "m".repeat(200)),
        );
        for bad in [
            r#""modelId":"""#.to_string(),
            r#""modelId":"has space""#.to_string(),
            r#""modelId":null"#.to_string(),
            r#""modelId":7"#.to_string(),
            format!(r#""modelId":"{}""#, "m".repeat(201)),
            r#""effort":"extreme""#.to_string(),
            r#""effort":null"#.to_string(),
            r#""permission":"admin""#.to_string(),
            r#""permission":true"#.to_string(),
        ] {
            rejects("thread.send", &format!("{{{base},{bad}}}"));
        }
    }

    #[test]
    fn thread_send_accepts_queue_sandbox_and_approval_modes() {
        let base = r#""threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","prompt":"hi","presetId":"builder","route":"acp""#;
        for mode in ["steer", "queue"] {
            accepts(
                "thread.send",
                &format!(r#"{{{base},"queueMode":"{mode}"}}"#),
            );
        }
        for sandbox in ["read-only", "workspace", "full-access"] {
            accepts(
                "thread.send",
                &format!(r#"{{{base},"sandboxPolicy":"{sandbox}"}}"#),
            );
        }
        for approval in ["on-request", "auto"] {
            accepts(
                "thread.send",
                &format!(r#"{{{base},"approvalMode":"{approval}"}}"#),
            );
        }
        for bad in [
            r#""queueMode":"later""#,
            r#""queueMode":null"#,
            r#""sandboxPolicy":"root""#,
            r#""approvalMode":true"#,
        ] {
            rejects("thread.send", &format!("{{{base},{bad}}}"));
        }
    }

    #[test]
    fn rewind_and_queue_requests_are_strictly_validated() {
        let t = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let u = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        accepts(
            "turn.rewind",
            &format!(r#"{{"threadId":"{t}","turnId":"{u}"}}"#),
        );
        accepts(
            "turn.rewind",
            &format!(r#"{{"threadId":"{t}","turnId":"{u}","scope":"code"}}"#),
        );
        rejects(
            "turn.rewind",
            &format!(r#"{{"threadId":"{t}","turnId":"{u}","scope":"all"}}"#),
        );
        rejects(
            "turn.rewind",
            &format!(r#"{{"threadId":"{t}","turnId":"x"}}"#),
        );
        rejects(
            "turn.rewind",
            &format!(r#"{{"threadId":"{t}","turnId":"{u}","path":"C:/"}}"#),
        );
        for kind in ["queue.list", "checkpoint.list"] {
            accepts(kind, &format!(r#"{{"threadId":"{t}"}}"#));
            rejects(kind, &format!(r#"{{"threadId":"{t}","extra":1}}"#));
            rejects(kind, r#"{"threadId":"nope"}"#);
        }
        for kind in ["queue.cancel", "queue.promote"] {
            accepts(kind, &format!(r#"{{"threadId":"{t}","itemId":"q-1"}}"#));
            rejects(kind, &format!(r#"{{"threadId":"{t}","itemId":"  "}}"#));
            rejects(
                kind,
                &format!(r#"{{"threadId":"{t}","itemId":"{}"}}"#, "i".repeat(129)),
            );
            rejects(kind, r#"{"threadId":"nope","itemId":"q-1"}"#);
        }
    }

    #[test]
    fn symbol_rewind_request_accepts_bounded_worktree_path() {
        let t = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let u = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let base = format!(
            r#""threadId":"{t}","turnId":"{u}","filePath":"src/a.ts","symbolName":"foo""#
        );
        accepts("turn.rewind.symbol", &format!("{{{base}}}"));
        accepts(
            "turn.rewind.symbol",
            &format!(r#"{{{base},"kind":"function","worktreePath":"C:/repo/wt"}}"#),
        );
        accepts(
            "turn.rewind.symbol",
            &format!(r#"{{{base},"worktreePath":"{}"}}"#, "w".repeat(4096)),
        );
        for bad in [
            r#""worktreePath":"""#.to_string(),
            r#""worktreePath":"   ""#.to_string(),
            r#""worktreePath":null"#.to_string(),
            format!(r#""worktreePath":"{}""#, "w".repeat(4097)),
            r#""cwd":"C:/repo""#.to_string(),
        ] {
            rejects("turn.rewind.symbol", &format!("{{{base},{bad}}}"));
        }
    }

    fn json(raw: &str) -> Value {
        serde_json::from_str(raw).expect("test fixture JSON")
    }

    fn rejects(kind: &str, raw: &str) {
        let err = validate_durable_request(kind, &json(raw))
            .expect_err("strict validation must reject this payload");
        assert_eq!(err.code(), "malformed");
        assert_eq!(
            err.to_string(),
            format!("malformed message: {DURABLE_REJECTED}")
        );
        assert!(!err.to_string().contains("SECRET"), "no value echo");
    }

    fn accepts(kind: &str, raw: &str) {
        validate_durable_request(kind, &json(raw))
            .unwrap_or_else(|e| panic!("{kind} must accept valid payload: {e}"));
    }

    #[test]
    fn terminal_open_accepts_profile_and_no_project_and_lists_profiles() {
        // No project open: no worktreeRoot, the engine uses the home folder.
        accepts("terminal.open", r#"{"cols":80,"rows":24}"#);
        accepts(
            "terminal.open",
            r#"{"worktreeRoot":"C:\\repo","cols":80,"rows":24,"profile":"pwsh"}"#,
        );
        accepts("terminal.open", r#"{"cols":80,"rows":24,"profile":"zsh"}"#);
        accepts("terminal.profiles", r#"{}"#);
        rejects(
            "terminal.open",
            r#"{"cols":80,"rows":24,"profile":"evil.exe"}"#,
        );
        rejects("terminal.open", r#"{"cols":80,"rows":24,"profile":7}"#);
        rejects(
            "terminal.open",
            r#"{"worktreeRoot":"  ","cols":80,"rows":24}"#,
        );
        rejects("terminal.profiles", r#"{"x":1}"#);
    }

    const THREAD_ID: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const TURN_ID: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    #[test]
    fn git_diff_accepts_summary_only_and_rename_paths() {
        accepts(
            "git.diff",
            r#"{"repoPath":"C:\\repo","staged":false,"summaryOnly":true}"#,
        );
        accepts(
            "git.diff",
            r#"{"repoPath":"C:\\repo","staged":true,"filePath":"src/new.ts","oldFilePath":"src/old.ts"}"#,
        );
        rejects(
            "git.diff",
            r#"{"repoPath":"C:\\repo","staged":false,"summaryOnly":"yes"}"#,
        );
        rejects(
            "git.diff",
            r#"{"repoPath":"C:\\repo","staged":false,"filePath":"src/new.ts","oldFilePath":"../outside.ts"}"#,
        );
    }

    #[test]
    fn git_hunk_apply_bulk_modes_need_no_file_path() {
        let sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        for mode in ["stage_all", "unstage_all"] {
            accepts(
                "git.hunk.apply",
                &format!(
                    r#"{{"repoPath":"C:\\repo","mode":"{mode}","expectedIndexVersion":"{sha}"}}"#
                ),
            );
        }
        accepts(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"revert_file","filePath":"src/a.ts","expectedIndexVersion":"{sha}"}}"#
            ),
        );
        rejects(
            "git.hunk.apply",
            &format!(r#"{{"repoPath":"C:\\repo","mode":"revert_file","expectedIndexVersion":"{sha}"}}"#),
        );
        rejects(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"stage_all","filePath":"../x","expectedIndexVersion":"{sha}"}}"#
            ),
        );
    }

    #[test]
    fn git_branches_branch_action_and_sync_validate_names_and_actions() {
        accepts("git.branches", r#"{"repoPath":"C:\\repo"}"#);
        rejects("git.branches", r#"{"repoPath":"C:\\repo","extra":1}"#);

        accepts(
            "git.branch.action",
            r#"{"repoPath":"C:\\repo","action":"checkout","branch":"feat/x"}"#,
        );
        accepts(
            "git.branch.action",
            r#"{"repoPath":"C:\\repo","action":"create","branch":"fix/y-1"}"#,
        );
        for bad in ["-f", "a..b", "has space", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", ""] {
            let bad = serde_json::to_string(bad).expect("json string");
            rejects(
                "git.branch.action",
                &format!(r#"{{"repoPath":"C:\\repo","action":"checkout","branch":{bad}}}"#),
            );
            rejects(
                "git.sync",
                &format!(r#"{{"repoPath":"C:\\repo","action":"push","branch":{bad}}}"#),
            );
        }
        rejects(
            "git.branch.action",
            r#"{"repoPath":"C:\\repo","action":"delete","branch":"feat/x"}"#,
        );

        for action in [
            "pull",
            "pull_origin",
            "push",
            "fetch",
            "fetch_origin",
            "stash_push",
            "stash_pop",
        ] {
            accepts(
                "git.sync",
                &format!(r#"{{"repoPath":"C:\\repo","action":"{action}"}}"#),
            );
        }
        accepts(
            "git.sync",
            r#"{"repoPath":"C:\\repo","action":"push","branch":"feat/x"}"#,
        );
        rejects("git.sync", r#"{"repoPath":"C:\\repo","action":"reset"}"#);
        rejects(
            "git.sync",
            r#"{"repoPath":"C:\\repo","action":"push","branch":7}"#,
        );
    }

    #[test]
    fn git_hunk_apply_allows_revert_and_thread_id() {
        let sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        accepts(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"revert_hunk","filePath":"src/a.ts","hunkPatch":"@@ -1,1 +1,1 @@\n-a\n+b\n","expectedIndexVersion":"{sha}"}}"#
            ),
        );
        accepts(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"revert_hunk","filePath":"src/a.ts","hunkPatch":"@@ -1,1 +1,1 @@\n-a\n+b\n","expectedIndexVersion":"{sha}","threadId":"{THREAD_ID}"}}"#
            ),
        );
        rejects(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"revert_hunk","filePath":"src/a.ts","expectedIndexVersion":"{sha}","threadId":"not-a-uuid"}}"#
            ),
        );
        rejects(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"revert_hunk","filePath":"src/a.ts","expectedIndexVersion":"{sha}","foo":1}}"#
            ),
        );
        rejects(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"force_push","filePath":"src/a.ts","expectedIndexVersion":"{sha}"}}"#
            ),
        );
        accepts(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"stage_hunk","filePath":"src/a.ts","expectedIndexVersion":"{sha}"}}"#
            ),
        );
    }

    #[test]
    fn thread_ops_validation_accepts_valid_requests() {
        accepts(
            "thread.archive",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","archived":true}"#,
        );
        accepts(
            "thread.pin",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","pinned":false}"#,
        );
        accepts("thread.list", r#"{"cursor":null,"limit":16}"#);
        accepts("thread.filter.set", r#"{"filter":"pinned"}"#);
        accepts("thread.filter.get", r#"{}"#);
        accepts(
            "search.query",
            r#"{"text":"hello","cursor":null,"limit":20}"#,
        );
        accepts(
            "message.parts.get",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","afterOrdinal":0}"#,
        );
        accepts(
            "checklist.get",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}"#,
        );
        accepts(
            "turn.split",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","caretByte":5}"#,
        );
        accepts("attachment.read", r#"{"refId":"issue:1"}"#);
        accepts(
            "attachment.read",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","refId":"issue:1"}"#,
        );
        accepts("grant.issue", r#"{"refId":"issue:1","scope":"read"}"#);
        accepts("grant.revoke", r#"{"refId":"issue:1"}"#);
        accepts(
            "blob.put",
            r#"{"mediaType":"image/png","width":4,"height":4,"contentBase64":"AQIDBA=="}"#,
        );
        accepts(
            "blob.get",
            r#"{"digest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}"#,
        );
        accepts(
            "blob.get",
            r#"{"digest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","kind":"text"}"#,
        );
        rejects(
            "blob.get",
            r#"{"digest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","kind":"video"}"#,
        );
        accepts("direct.route.status.get", r#"{}"#);
        accepts("harness.list", r#"{}"#);
        accepts(
            "harness.switch",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","targetRoute":"acp","targetHarnessId":"opencode","budgetBytes":16000}"#,
        );
        accepts(
            "thread.worktree.set",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","rootPath":"C:/work/repo"}"#,
        );
        accepts(
            "approval.list",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}"#,
        );
        accepts(
            "approval.respond",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","requestId":"apr-1","decision":"allow_tool_in_thread"}"#,
        );
        rejects(
            "approval.respond",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","requestId":"apr-1","decision":"bad_choice"}"#,
        );
        rejects(
            "harness.custom.upsert",
            r#"{"harnessId":"bad-prefix","displayName":"X","command":"x","args":["--acp"],"envAllowlist":[]}"#,
        );
        rejects(
            "blob.put",
            r#"{"mediaType":"image/svg+xml","width":4,"height":4,"contentBase64":"AQIDBA=="}"#,
        );
        rejects("blob.get", r#"{"digest":"bad"}"#);
    }

    #[test]
    fn thread_ops_validation_rejects_missing_wrong_and_unknown_fields() {
        rejects(
            "thread.archive",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}"#,
        );
        rejects(
            "thread.pin",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","pinned":"yes"}"#,
        );
        rejects(
            "thread.list",
            r#"{"cursor":null,"limit":9999,"SECRET":"x"}"#,
        );
        rejects("thread.filter.set", r#"{"filter":"unknown"}"#);
        rejects("thread.filter.get", r#"{"unexpected":true}"#);
        rejects("search.query", r#"{"text":"","cursor":null,"limit":20}"#);
        rejects(
            "message.parts.get",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","afterOrdinal":-1}"#,
        );
        rejects(
            "checklist.get",
            r#"{"threadId":"bad","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}"#,
        );
        rejects(
            "turn.split",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","turnId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","SECRET":"x"}"#,
        );
        rejects(
            "attachment.read",
            r#"{"threadId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","refId":"http://SECRET"}"#,
        );
        rejects("grant.issue", r#"{"refId":"issue:1","scope":"admin"}"#);
        rejects(
            "grant.revoke",
            r#"{"refId":"issue:1","principal":"SECRET"}"#,
        );
    }

    #[test]
    fn turn_split_caret_boundary_validation() {
        let base = format!(r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","caretByte":{{}}}}"#);
        accepts("turn.split", &base.replace("{}", "0"));
        accepts("turn.split", &base.replace("{}", "9007199254740993"));
        rejects("turn.split", &base.replace("{}", "-1"));
        rejects("turn.split", &base.replace("{}", "1.5"));
        rejects("turn.split", &base.replace("{}", "true"));
        rejects("turn.split", &base.replace("{}", "null"));
        rejects("turn.split", &base.replace("{}", "9223372036854775808"));
    }

    #[test]
    fn unknown_durable_type_rejected_by_validation() {
        rejects("thread.append", r#"{}"#);
        assert!(THREAD_ID.starts_with("aaaaaaaa"));
    }

    #[test]
    fn genui_v1_requests_render_mode_and_endpoint_ui_tier_validation() {
        let send_base = format!(
            r#""threadId":"{THREAD_ID}","prompt":"hi","presetId":"builder","route":"openrouter""#
        );
        for mode in ["auto", "cards", "text-only"] {
            accepts(
                "thread.send",
                &format!(r#"{{{send_base},"renderMode":"{mode}"}}"#),
            );
        }
        rejects(
            "thread.send",
            &format!(r#"{{{send_base},"renderMode":"html"}}"#),
        );
        rejects(
            "thread.send",
            &format!(r#"{{{send_base},"renderMode":123}}"#),
        );

        for tier in ["frontier-spec", "guided-tools", "markdown-only"] {
            accepts(
                "provider.model.add",
                &format!(
                    r#"{{"providerId":"custom:local","modelId":"qwen3-8b","uiTier":"{tier}"}}"#
                ),
            );
        }
        rejects(
            "provider.model.add",
            r#"{"providerId":"custom:local","modelId":"qwen3-8b","uiTier":"super"}"#,
        );

        accepts(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-1","interaction":{{"kind":"submit","value":{{"selected":"opt-a"}}}}}}"#
            ),
        );
        accepts(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-2","interaction":{{"kind":"local","patches":[{{"op":"replace","path":"/state/tab","value":"one"}}]}}}}"#
            ),
        );
        accepts("ui_spec_patch", r#"{}"#);
        accepts("ui_action_result", r#"{}"#);

        rejects(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-1","principal":"SECRET","interaction":{{"kind":"submit","value":"a"}}}}"#
            ),
        );
        rejects(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-1","interaction":{{"kind":"submit","value":{{"apiKey":"SECRET"}}}}}}"#
            ),
        );
        rejects(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"{THREAD_ID}","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-1","interaction":{{"kind":"local","patches":[{{"op":"add","path":"/__proto__/x","value":true}}]}}}}"#
            ),
        );
        rejects(
            "ui_interaction_submit",
            &format!(
                r#"{{"threadId":"bad","turnId":"{TURN_ID}","blockId":"blk-1","actionId":"act-1","interaction":{{"kind":"submit","value":"a"}}}}"#
            ),
        );

        accepts(
            "workspace.openExternal",
            r#"{"worktreeRoot":"/home/dev/repo","relPath":"src/index.ts","appId":"vscode","distro":"Ubuntu"}"#,
        );
        rejects(
            "workspace.openExternal",
            r#"{"worktreeRoot":"/home/dev/repo","relPath":"src/\u0000evil.ts","appId":"vscode"}"#,
        );
        rejects(
            "workspace.openExternal",
            r#"{"worktreeRoot":"/home/dev/\u0000repo","appId":"vscode"}"#,
        );
        rejects(
            "workspace.openExternal",
            r#"{"worktreeRoot":"/home/dev/repo","distro":"Ubuntu\u0000"}"#,
        );
        rejects(
            "workspace.openExternal",
            r#"{"worktreeRoot":"/home/dev/repo","appId":"cmd"}"#,
        );
    }

    #[test]
    fn workspace_path_fields_must_stay_worktree_relative() {
        const H: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let bad_rel = [
            "../outside",
            "src/../../outside",
            "src\\..\\..\\outside",
            "/etc/passwd",
            "\\\\server\\share",
            "C:\\Windows\\win.ini",
            "c:relative",
            "src/\0evil.ts",
            "   ",
        ];

        accepts("explorer.list", r#"{"rootPath":"C:\\repo"}"#);
        accepts("explorer.list", r#"{"rootPath":"C:\\repo","relPath":""}"#);
        accepts("explorer.list", r#"{"rootPath":"C:\\repo","relPath":"src/lib"}"#);
        accepts("explorer.read", r#"{"rootPath":"C:\\repo","relPath":"src/a..b.ts"}"#);
        accepts("git.diff", r#"{"repoPath":"C:\\repo","staged":false,"filePath":"src/a.ts"}"#);
        accepts("git.log", r#"{"repoPath":"C:\\repo","filePath":""}"#);
        accepts("git.blame", r#"{"repoPath":"C:\\repo","filePath":"src/a.ts"}"#);
        accepts(
            "git.hunk.apply",
            &format!(
                r#"{{"repoPath":"C:\\repo","mode":"stage_file","filePath":"src/a.ts","expectedIndexVersion":"{H}"}}"#
            ),
        );
        accepts(
            "workspace.openExternal",
            r#"{"worktreeRoot":"C:\\repo","relPath":""}"#,
        );

        for rel in bad_rel {
            let rel = serde_json::to_string(rel).expect("json string");
            rejects(
                "explorer.list",
                &format!(r#"{{"rootPath":"C:\\repo","relPath":{rel}}}"#),
            );
            rejects(
                "explorer.read",
                &format!(r#"{{"rootPath":"C:\\repo","relPath":{rel}}}"#),
            );
            rejects(
                "git.diff",
                &format!(r#"{{"repoPath":"C:\\repo","staged":true,"filePath":{rel}}}"#),
            );
            rejects(
                "git.log",
                &format!(r#"{{"repoPath":"C:\\repo","filePath":{rel}}}"#),
            );
            rejects(
                "git.blame",
                &format!(r#"{{"repoPath":"C:\\repo","filePath":{rel}}}"#),
            );
            rejects(
                "git.hunk.apply",
                &format!(
                    r#"{{"repoPath":"C:\\repo","mode":"stage_file","filePath":{rel},"expectedIndexVersion":"{H}"}}"#
                ),
            );
            rejects(
                "workspace.openExternal",
                &format!(r#"{{"worktreeRoot":"C:\\repo","relPath":{rel}}}"#),
            );
        }
        rejects("explorer.read", r#"{"rootPath":"C:\\repo","relPath":""}"#);
        rejects(
            "workspace.openExternal",
            r#"{"worktreeRoot":"C:\\repo","relPath":7}"#,
        );
    }

    #[test]
    fn rewind_paths_reject_nul() {
        assert!(is_relative_worktree_path("src/a.ts"));
        assert!(!is_relative_worktree_path("src/a\0.ts"));
        assert!(!is_relative_worktree_path("\0"));
    }

    #[test]
    fn subagent_requests_are_strictly_validated() {
        let t = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let u = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let tok = "0123456789abcdef0123456789abcdef";
        accepts("subagent.list", &format!(r#"{{"threadId":"{t}"}}"#));
        accepts(
            "subagent.list",
            &format!(r#"{{"threadId":"{t}","turnId":"{u}"}}"#),
        );
        rejects(
            "subagent.list",
            &format!(r#"{{"threadId":"{t}","turnId":"bad"}}"#),
        );
        accepts(
            "subagent.abort",
            &format!(r#"{{"threadId":"{t}","runId":"run-1"}}"#),
        );
        rejects(
            "subagent.abort",
            &format!(r#"{{"threadId":"{t}","runId":"  "}}"#),
        );
        // `subagent.spawn` is webview-forbidden (see `webview_cannot_send_subagent_spawn`), so
        // its payload contract is exercised through the dedicated validator instead.
        let spawn_ok = |raw: &str| {
            validate_subagent_spawn_payload(&json(raw))
                .unwrap_or_else(|e| panic!("spawn payload must be accepted: {e}"))
        };
        let spawn_bad = |raw: &str| {
            let err = validate_subagent_spawn_payload(&json(raw))
                .expect_err("spawn payload must be rejected");
            assert_eq!(err.code(), "malformed");
        };
        spawn_ok(&format!(
            r#"{{"token":"{tok}","profileId":"implement","task":"Edit file","stepLabels":["Read","Edit"],"claimFilePaths":["src/a.ts"]}}"#
        ));
        spawn_bad(r#"{"token":"short","profileId":"explore","task":"Scan"}"#);
        spawn_bad(&format!(
            r#"{{"token":"{tok}","profileId":"implement","task":"Escape","claimFilePaths":["../a.ts"]}}"#
        ));
        spawn_bad(&format!(
            r#"{{"token":"{tok}","profileId":"implement","task":"Drive","claimFilePaths":["C:/a.ts"]}}"#
        ));
        accepts("subagent.update", r#"{}"#);
        accepts("subagents.settings.get", r#"{}"#);
        rejects("subagents.settings.get", r#"{"extra":1}"#);
        accepts(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":true,"maxConcurrency":3,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        accepts(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":false,"maxConcurrency":1,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":true,"maxConcurrency":5,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":true,"maxConcurrency":0,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":true,"maxConcurrency":2,"profiles":[]}}"#,
        );
        // `allowSwarm` was removed; a stale client sending it is rejected.
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"enableSubagents":true,"allowSwarm":true,"maxConcurrency":2,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"enabled":"yes","maxConcurrency":2,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        // The pre-rename `enabled` key is still accepted (legacy SQLite rows / old UI builds).
        accepts(
            "subagents.settings.set",
            r#"{"settings":{"enabled":true,"maxConcurrency":3,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
        // Neither toggle key at all is rejected.
        rejects(
            "subagents.settings.set",
            r#"{"settings":{"maxConcurrency":2,"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}]}}"#,
        );
    }

    #[test]
    fn subagent_dispatch_and_repo_agent_requests_are_strictly_validated() {
        let t = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        accepts(
            "subagent.dispatch",
            &format!(r#"{{"threadId":"{t}","profileId":"explore","task":"Scan the repo"}}"#),
        );
        rejects(
            "subagent.dispatch",
            r#"{"threadId":"bad","profileId":"explore","task":"Scan"}"#,
        );
        rejects(
            "subagent.dispatch",
            &format!(r#"{{"threadId":"{t}","profileId":"explore","task":"   "}}"#),
        );
        rejects(
            "subagent.dispatch",
            &format!(r#"{{"threadId":"{t}","profileId":"","task":"Scan"}}"#),
        );
        rejects(
            "subagent.dispatch",
            &format!(r#"{{"threadId":"{t}","profileId":"explore","task":"Scan","token":"x"}}"#),
        );
        accepts("subagents.repoAgents.scan", r#"{}"#);
        accepts(
            "subagents.repoAgents.scan",
            &format!(r#"{{"threadId":"{t}","includeForeign":true}}"#),
        );
        rejects("subagents.repoAgents.scan", r#"{"extra":1}"#);
        rejects(
            "subagents.repoAgents.scan",
            r#"{"threadId":"bad","includeForeign":true}"#,
        );
        let profile = |id: &str| {
            format!(
                r#"{{"id":"{id}","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}}"#
            )
        };
        accepts(
            "subagents.repoAgents.import",
            &format!(r#"{{"profiles":[{}]}}"#, profile("explore")),
        );
        rejects(
            "subagents.repoAgents.import",
            &format!(
                r#"{{"profiles":[{},{}]}}"#,
                profile("explore"),
                profile("explore")
            ),
        );
        rejects("subagents.repoAgents.import", r#"{"profiles":[]}"#);
    }

    #[test]
    fn subagent_hooks_are_strictly_validated() {
        let profile = |hooks: &str| {
            format!(
                r#"{{"profiles":[{{"id":"implement","name":"Implement","role":"Write","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"worktree","maxTurns":8,"hooks":[{hooks}]}}]}}"#
            )
        };
        accepts(
            "subagents.repoAgents.import",
            &profile(
                r#"{"event":"onBeforeToolCall","action":"block","matcher":"run_command"}
                ,{"event":"onFileMutated","action":"command","command":"npm test","timeoutMs":1000}
                ,{"event":"onTurnCompleted","action":"auto-fix","command":"biome check --write"}"#,
            ),
        );
        // `command` is required for every action except `block`.
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"onBeforeToolCall","action":"command"}"#),
        );
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"onBeforeToolCall","action":"auto-fix","command":"  "}"#),
        );
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"nope","action":"block"}"#),
        );
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"onBeforeToolCall","action":"nope"}"#),
        );
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"onBeforeToolCall","action":"block","timeoutMs":99}"#),
        );
        rejects(
            "subagents.repoAgents.import",
            &profile(r#"{"event":"onBeforeToolCall","action":"block","extra":1}"#),
        );
        accepts(
            "subagents.repoAgents.import",
            r#"{"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8,"instructions":"Be brief","sourcePath":".usagii/agents/explore.md"}]}"#,
        );
        rejects(
            "subagents.repoAgents.import",
            r#"{"profiles":[{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8,"sourcePath":"  "}]}"#,
        );
    }

    #[test]
    fn project_settings_frames_mirror_ts_schema() {
        accepts("project.settings.get", r#"{"rootPath":"C:\\repo"}"#);
        rejects("project.settings.get", r#"{"rootPath":"   "}"#);
        rejects("project.settings.get", r#"{}"#);
        let ok = r#"{"rootPath":"/home/u/repo","autoVerify":{"enabled":true,"command":"bun test","maxRetries":2,"timeoutMs":300000}}"#;
        accepts("project.settings.set", ok);
        rejects(
            "project.settings.set",
            r#"{"rootPath":"/r","autoVerify":{"enabled":true,"command":"bun test","maxRetries":6,"timeoutMs":300000}}"#,
        );
        rejects(
            "project.settings.set",
            r#"{"rootPath":"/r","autoVerify":{"enabled":true,"command":"a\nb","maxRetries":2,"timeoutMs":300000}}"#,
        );
        rejects(
            "project.settings.set",
            r#"{"rootPath":"/r","autoVerify":{"enabled":true,"command":"x","maxRetries":2,"timeoutMs":10}}"#,
        );
        rejects(
            "project.settings.set",
            r#"{"rootPath":"/r","autoVerify":{"enabled":"yes","command":"x","maxRetries":2,"timeoutMs":300000}}"#,
        );
        rejects(
            "project.settings.set",
            r#"{"rootPath":"/r","autoVerify":{"enabled":true,"command":"x","maxRetries":2,"timeoutMs":300000,"extra":1}}"#,
        );
    }

    #[test]
    fn usage_settings_frames_mirror_ts_schema() {
        accepts("usage.settings.get", r#"{}"#);
        rejects("usage.settings.get", r#"{"extra":1}"#);
        accepts(
            "usage.settings.set",
            r#"{"settings":{"version":1,"order":["claude-quota","openrouter-credit"],"hidden":["openrouter-credit"]}}"#,
        );
        accepts("usage.settings.set", r#"{"settings":{}}"#);
        rejects("usage.settings.set", r#"{"settings":{"version":2}}"#);
        rejects("usage.settings.set", r#"{"settings":{"order":["  "]}}"#);
        rejects(
            "usage.settings.set",
            r#"{"settings":{"order":["bad\u0000id"]}}"#,
        );
        rejects("usage.settings.set", r#"{"settings":{"order":[1]}}"#);
        rejects("usage.settings.set", r#"{"settings":{"hidden":"claude"}}"#);
        rejects("usage.settings.set", r#"{"settings":{"pctLeft":90}}"#);
        rejects("usage.settings.set", r#"{}"#);
        let ids = |n: usize| {
            (0..n)
                .map(|i| format!(r#""m-{i}""#))
                .collect::<Vec<_>>()
                .join(",")
        };
        accepts(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"order":[{}]}}}}"#, ids(64)),
        );
        rejects(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"hidden":[{}]}}}}"#, ids(65)),
        );
        let long_id = "x".repeat(129);
        rejects(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"order":["{long_id}"]}}}}"#),
        );
        // 65 raw ids that would dedupe to fewer must still be rejected: the cap is checked before
        // dedupe (parity with the Zod `.max(64)` + transform order).
        rejects(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"order":[{},"m-0"]}}}}"#, ids(64)),
        );
        // Code-point length parity with Zod v4 `.max`: 64 astral chars (128 UTF-16 units) pass,
        // 129 fail.
        accepts(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"order":["{}"]}}}}"#, "🦀".repeat(64)),
        );
        rejects(
            "usage.settings.set",
            &format!(r#"{{"settings":{{"order":["{}"]}}}}"#, "🦀".repeat(129)),
        );
    }

    #[test]
    fn subagents_settings_set_rejects_duplicate_profile_ids() {
        let profile = |id: &str| {
            format!(
                r#"{{"id":"{id}","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}}"#
            )
        };
        let settings = |profiles: &[String]| {
            format!(
                r#"{{"settings":{{"enableSubagents":false,"maxConcurrency":2,"profiles":[{}]}}}}"#,
                profiles.join(",")
            )
        };
        accepts(
            "subagents.settings.set",
            &settings(&[profile("explore"), profile("verify")]),
        );
        rejects(
            "subagents.settings.set",
            &settings(&[profile("explore"), profile("verify"), profile("explore")]),
        );
    }

    #[test]
    fn subagents_settings_set_accepts_boolean_profile_enabled_only() {
        let settings = |extra: &str| {
            format!(
                r#"{{"settings":{{"enableSubagents":true,"maxConcurrency":2,"profiles":[{{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8{extra}}}]}}}}"#
            )
        };
        accepts("subagents.settings.set", &settings(""));
        accepts("subagents.settings.set", &settings(r#","enabled":false"#));
        accepts("subagents.settings.set", &settings(r#","enabled":true"#));
        rejects("subagents.settings.set", &settings(r#","enabled":"no""#));
        rejects("subagents.settings.set", &settings(r#","enabled":0"#));
    }

    #[test]
    fn subagents_settings_set_validates_profile_tool_policies() {
        let settings = |extra: &str| {
            format!(
                r#"{{"settings":{{"enableSubagents":true,"maxConcurrency":2,"profiles":[{{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8{extra}}}]}}}}"#
            )
        };
        let all = r#","toolPolicies":{"a":"inherit","b":"allow","c":"ask","d":"deny"}"#;
        accepts("subagents.settings.set", &settings(all));
        let method = "subagents.settings.set";
        rejects(
            method,
            &settings(r#","toolPolicies":{"read_file":"maybe"}"#),
        );
        rejects(method, &settings(r#","toolPolicies":{"":"allow"}"#));
        rejects(method, &settings(r#","toolPolicies":["read_file"]"#));
    }

    #[test]
    fn subagents_settings_set_counts_profile_role_in_chars() {
        let settings = |role: &str| {
            format!(
                r#"{{"settings":{{"enableSubagents":true,"maxConcurrency":2,"profiles":[{{"id":"explore","name":"Explore","role":"{role}","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}}]}}}}"#
            )
        };
        // 280 Japanese chars are 840 UTF-8 bytes: the TS schema's 1..=280 char bound accepts it,
        // so the shell must not reject it on a byte count.
        accepts("subagents.settings.set", &settings(&"あ".repeat(280)));
        rejects("subagents.settings.set", &settings(&"a".repeat(281)));
    }

    #[test]
    fn subagents_settings_set_validates_fallback_models() {
        let settings = |extra: &str| {
            format!(
                r#"{{"settings":{{"enableSubagents":true,"maxConcurrency":2,"profiles":[{{"id":"explore","name":"Explore","role":"Scan","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8{extra}}}]}}}}"#
            )
        };
        let fallback = |i: usize| {
            format!(
                r#"{{"harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini-{i}","reasoningEffort":"medium"}}"#
            )
        };
        let fallbacks = |n: usize| {
            format!(
                r#","fallbackModels":[{}]"#,
                (0..n).map(fallback).collect::<Vec<_>>().join(",")
            )
        };
        accepts("subagents.settings.set", &settings(&fallbacks(2)));
        // Exactly 4 is the schema's `.max(4)`; 5 is over the cap.
        accepts("subagents.settings.set", &settings(&fallbacks(4)));
        rejects("subagents.settings.set", &settings(&fallbacks(5)));
        // An empty array is allowed by `.max(4)` with no `.min`.
        accepts(
            "subagents.settings.set",
            &settings(r#","fallbackModels":[]"#),
        );
        // A fallback is a strict object: unknown keys, bad effort values and non-objects fail.
        rejects(
            "subagents.settings.set",
            &settings(
                r#","fallbackModels":[{"harnessId":"opencode","providerId":"openai","modelId":"m","extra":1}]"#,
            ),
        );
        rejects(
            "subagents.settings.set",
            &settings(
                r#","fallbackModels":[{"harnessId":"opencode","providerId":"openai","modelId":"m","reasoningEffort":"turbo"}]"#,
            ),
        );
        rejects(
            "subagents.settings.set",
            &settings(r#","fallbackModels":["opencode"]"#),
        );
        rejects(
            "subagents.settings.set",
            &settings(
                r#","fallbackModels":[{"harnessId":"opencode","providerId":"openai","modelId":"  "}]"#,
            ),
        );
        // A fallback without the optional `reasoningEffort` is still valid.
        accepts(
            "subagents.settings.set",
            &settings(
                r#","fallbackModels":[{"harnessId":"opencode","providerId":"openai","modelId":"default"}]"#,
            ),
        );
        // `fallbackModels` must be an array, not an object.
        rejects(
            "subagents.settings.set",
            &settings(r#","fallbackModels":{}"#),
        );
    }

    #[test]
    fn subagents_settings_set_role_bounds_are_280_chars() {
        let settings = |role: &str| {
            format!(
                r#"{{"settings":{{"enableSubagents":true,"maxConcurrency":2,"profiles":[{{"id":"explore","name":"Explore","role":"{role}","harnessId":"opencode","providerId":"openai","modelId":"gpt-4.1-mini","reasoningEffort":"low","workspaceMode":"read_only","maxTurns":8}}]}}}}"#
            )
        };
        accepts("subagents.settings.set", &settings(&"a".repeat(200)));
        rejects("subagents.settings.set", &settings(&"a".repeat(281)));
    }

    #[test]
    fn webview_cannot_send_subagent_spawn() {
        let tok = "0123456789abcdef0123456789abcdef";
        let valid = format!(
            r#"{{"token":"{tok}","profileId":"implement","task":"Edit file","claimFilePaths":["src/a.ts"]}}"#
        );
        // Even a payload that satisfies the spawn contract is rejected from the webview.
        assert!(validate_subagent_spawn_payload(&json(&valid)).is_ok());
        rejects("subagent.spawn", &valid);
        rejects("subagent.spawn", r#"{}"#);
        assert!(is_webview_forbidden_request("subagent.spawn"));
        // Wire parity is unchanged: the type remains known at the envelope level, and the
        // engine's reply stays accepted.
        assert!(MESSAGE_TYPES.contains(&"subagent.spawn"));
        assert_eq!(MESSAGE_TYPES.len(), 249);
        accepts("subagent.spawn.result", r#"{}"#);
        assert!(!is_webview_forbidden_request("subagent.spawn.result"));
        for kind in WEBVIEW_FORBIDDEN_REQUEST_TYPES {
            assert!(
                MESSAGE_TYPES.contains(&kind),
                "{kind} must stay a known wire type"
            );
        }
    }

    #[test]
    fn webview_cannot_send_genui_bridge_call() {
        let tok = "0123456789abcdef0123456789abcdef";
        let valid = format!(
            r#"{{"token":"{tok}","tool":"ask_user_choice","arguments":{{"q":"Pick","opts":[{{"id":"a","label":"A"}}]}}}}"#
        );
        // Bridge-token only: the webview can never drive a GenUI MCP tool call.
        rejects("genui.bridge.call", &valid);
        assert!(is_webview_forbidden_request("genui.bridge.call"));
        assert!(MESSAGE_TYPES.contains(&"genui.bridge.call"));
        assert!(MESSAGE_TYPES.contains(&"genui.bridge.result"));
        assert!(!is_webview_forbidden_request("genui.bridge.result"));
        accepts("genui.bridge.result", r#"{}"#);
    }
}
