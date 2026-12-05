//! Async Windows named-pipe client enforcing R4 envelope validation on both directions.

use std::fmt;
use std::os::windows::io::AsRawHandle;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};

use crate::protocol::{parse_envelope, Envelope, ProtocolError};

/// Errors produced by named-pipe I/O or R4 envelope validation.
#[derive(Debug)]
pub enum PipeError {
    Io(std::io::Error),
    Protocol(ProtocolError),
    Closed,
    /// The process serving the pipe is not running as the current Windows user.
    UntrustedServer,
}

impl fmt::Display for PipeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(err) => write!(f, "pipe I/O error: {err}"),
            Self::Protocol(err) => write!(f, "pipe protocol error: {err}"),
            Self::Closed => write!(f, "pipe closed"),
            Self::UntrustedServer => write!(f, "pipe server is not the current user"),
        }
    }
}

impl std::error::Error for PipeError {}

impl From<std::io::Error> for PipeError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

impl From<ProtocolError> for PipeError {
    fn from(value: ProtocolError) -> Self {
        Self::Protocol(value)
    }
}

/// Validates an outbound wire line using the Rust R4 envelope checker before writing.
pub fn validate_outbound_frame(raw_json: &str) -> Result<Envelope, PipeError> {
    parse_envelope(raw_json).map_err(PipeError::Protocol)
}

/// Async NDJSON client connected to the per-user Usagii engine pipe.
pub struct PipeClient {
    reader: BufReader<NamedPipeClient>,
}

impl PipeClient {
    /// Connects to an already-listening Windows named pipe and verifies, before any frame is
    /// written, that the serving process runs as the current Windows user (anti-squatting).
    pub fn connect(pipe_name: &str) -> Result<Self, PipeError> {
        let client = ClientOptions::new().open(pipe_name)?;
        crate::user::verify_pipe_server_is_current_user(client.as_raw_handle())
            .map_err(|_| PipeError::UntrustedServer)?;
        Ok(Self {
            reader: BufReader::new(client),
        })
    }

    /// Returns the OS-reported server PID, not a PID supplied in a wire frame.
    pub(crate) fn server_pid(&self) -> Result<u32, PipeError> {
        use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

        let mut pid = 0;
        // SAFETY: The pipe handle is live and `pid` is writable for the duration of the call.
        let ok =
            unsafe { GetNamedPipeServerProcessId(self.reader.get_ref().as_raw_handle(), &mut pid) };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(pid)
    }

    /// Validates `raw_json` with `parse_envelope` (R4), then writes it as one compact NDJSON line.
    pub async fn send_line(&mut self, raw_json: &str) -> Result<(), PipeError> {
        validate_outbound_frame(raw_json)?;
        let trimmed = raw_json.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.contains(['\r', '\n']) {
            return Err(PipeError::Protocol(ProtocolError::Malformed(
                "NDJSON frame must not contain embedded newlines".to_string(),
            )));
        }
        let inner = self.reader.get_mut();
        inner.write_all(trimmed.as_bytes()).await?;
        inner.write_all(b"\n").await?;
        inner.flush().await?;
        Ok(())
    }

    /// Reads one NDJSON line and validates it with `parse_envelope` (R4).
    /// Returns `Ok(None)` on clean EOF.
    pub async fn read_line(&mut self) -> Result<Option<(String, Envelope)>, PipeError> {
        let mut line = String::new();
        loop {
            line.clear();
            let n = self.reader.read_line(&mut line).await?;
            if n == 0 {
                return Ok(None);
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let env = parse_envelope(trimmed)?;
            return Ok(Some((trimmed.to_string(), env)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_outbound_frame_before_io() {
        let err = validate_outbound_frame(r#"{"v":99,"id":"1","type":"hello","payload":{}}"#)
            .expect_err("unknown version must be rejected");
        assert!(matches!(
            err,
            PipeError::Protocol(crate::protocol::ProtocolError::UnsupportedVersion(99))
        ));
    }

    #[test]
    fn accepts_valid_outbound_frame() {
        let env = validate_outbound_frame(
            r#"{"v":1,"id":"h1","type":"hello","payload":{"client":"shell"}}"#,
        )
        .expect("valid v1 frame must pass");
        assert_eq!(env.kind, "hello");
    }
}
