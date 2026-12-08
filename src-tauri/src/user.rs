//! Current Windows user SID lookup and per-user pipe/lock naming (R3).

use std::fmt;

/// Error obtaining the current user's security identifier.
#[derive(Debug)]
pub struct UserSidError(pub String);

impl fmt::Display for UserSidError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to resolve Windows user SID: {}", self.0)
    }
}

impl std::error::Error for UserSidError {}

/// Formats the per-user Windows named pipe path (`\\.\pipe\usagii-<SID>`).
pub fn pipe_name_for_sid(sid: &str) -> String {
    pipe_name_for_sid_with_instance(sid, None)
}

/// Formats the per-user Windows named pipe path, optionally scoped to a dev instance
/// (`\\.\pipe\usagii-<SID>-dev-<instance>`).
pub fn pipe_name_for_sid_with_instance(sid: &str, instance: Option<&str>) -> String {
    match instance {
        Some(inst) if !inst.is_empty() => format!(r"\\.\pipe\usagii-{sid}-dev-{inst}"),
        _ => format!(r"\\.\pipe\usagii-{sid}"),
    }
}

/// Formats the per-user Windows kernel mutex name (`Local\usagii-engine-<SID>`).
pub fn lock_name_for_sid(sid: &str) -> String {
    lock_name_for_sid_with_instance(sid, None)
}

/// Formats the per-user Windows kernel mutex name, optionally scoped to a dev instance
/// (`Local\usagii-engine-<SID>-dev-<instance>`).
pub fn lock_name_for_sid_with_instance(sid: &str, instance: Option<&str>) -> String {
    match instance {
        Some(inst) if !inst.is_empty() => format!(r"Local\usagii-engine-{sid}-dev-{inst}"),
        _ => format!(r"Local\usagii-engine-{sid}"),
    }
}

/// Sanitizes an optional dev-instance identifier into a safe ASCII slug (`[a-z0-9_-]`,
/// max 32 chars) for pipe/mutex isolation. Returns `None` when empty or containing no
/// valid characters.
pub fn sanitize_dev_instance(raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    let mut out = String::with_capacity(raw.len().min(32));
    for ch in raw.chars() {
        if out.len() >= 32 {
            break;
        }
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '-' || lower == '_' {
            out.push(lower);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

/// Formats the pre-rename (`uraura`) per-user engine mutex name (`Local\uraura-engine-<SID>`).
/// Only used to detect a still-running legacy engine; the shell never creates it.
pub fn legacy_lock_name_for_sid(sid: &str) -> String {
    format!(r"Local\uraura-engine-{sid}")
}

/// True when a named kernel mutex currently exists (some process holds a handle to it).
/// Opens with `SYNCHRONIZE` only and closes the handle immediately; never acquires the mutex.
/// An access-denied result also means the mutex exists. Always false on non-Windows.
#[cfg(windows)]
pub fn named_mutex_exists(name: &str) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED};
    use windows_sys::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};

    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call.
    let handle = unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, 0, wide.as_ptr()) };
    if handle.is_null() {
        // SAFETY: Reads the calling thread's last-error value set by OpenMutexW.
        return unsafe { GetLastError() } == ERROR_ACCESS_DENIED;
    }
    // SAFETY: `handle` was opened above and is released exactly once.
    unsafe {
        CloseHandle(handle);
    }
    true
}

/// True when a named kernel mutex currently exists. Always false on non-Windows.
#[cfg(not(windows))]
pub fn named_mutex_exists(_name: &str) -> bool {
    false
}

/// Resolves the current interactive user's Windows SID string (e.g. `S-1-5-21-...`).
#[cfg(windows)]
pub fn current_user_sid() -> Result<String, UserSidError> {
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: GetCurrentProcess returns a pseudo-handle that never needs closing.
    process_handle_user_sid(unsafe { GetCurrentProcess() })
}

/// Resolves the user SID of the process with `pid` (query-limited access only).
#[cfg(windows)]
pub fn process_user_sid(pid: u32) -> Result<String, UserSidError> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    if pid == 0 {
        return Err(UserSidError("process id 0 has no user".to_string()));
    }
    // SAFETY: OpenProcess with minimal query rights; the handle is closed below.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return Err(UserSidError(format!(
            "OpenProcess failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let result = process_handle_user_sid(process);
    // SAFETY: `process` was opened above and is released exactly once.
    unsafe {
        CloseHandle(process);
    }
    result
}

/// True when a pipe server's user SID is exactly the expected SID (case-sensitive, non-empty).
pub fn is_same_user(server_sid: &str, expected_sid: &str) -> bool {
    !expected_sid.is_empty() && server_sid == expected_sid
}

/// Verifies that the process serving a connected client pipe handle runs as the current user.
/// Guards against another account squatting the per-user pipe name before the engine starts.
#[cfg(windows)]
pub fn verify_pipe_server_is_current_user(
    pipe: std::os::windows::io::RawHandle,
) -> Result<(), UserSidError> {
    use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;

    let mut pid: u32 = 0;
    // SAFETY: `pipe` is a live client pipe handle owned by the caller; `pid` is writable.
    let ok = unsafe { GetNamedPipeServerProcessId(pipe.cast(), &mut pid) };
    if ok == 0 {
        return Err(UserSidError(format!(
            "GetNamedPipeServerProcessId failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let server = process_user_sid(pid)?;
    let expected = current_user_sid()?;
    if is_same_user(&server, &expected) {
        Ok(())
    } else {
        Err(UserSidError(
            "pipe server runs as a different user".to_string(),
        ))
    }
}

#[cfg(windows)]
fn process_handle_user_sid(
    process: windows_sys::Win32::Foundation::HANDLE,
) -> Result<String, UserSidError> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::System::Threading::OpenProcessToken;

    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: `process` is a valid process handle; OpenProcessToken writes a real handle on success.
    let ok = unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) };
    if ok == 0 {
        return Err(UserSidError(format!(
            "OpenProcessToken failed: {}",
            std::io::Error::last_os_error()
        )));
    }

    let result = (|| {
        let mut needed: u32 = 0;
        // SAFETY: First call queries required buffer size.
        unsafe {
            GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut needed);
        }
        if needed == 0 {
            return Err(UserSidError(format!(
                "GetTokenInformation size query failed: {}",
                std::io::Error::last_os_error()
            )));
        }

        let words = (needed as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buf = vec![0usize; words];
        // SAFETY: `buf` is usize-aligned (satisfies TOKEN_USER pointer alignment) and has >= `needed` bytes.
        let ok = unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                buf.as_mut_ptr().cast(),
                needed,
                &mut needed,
            )
        };
        if ok == 0 {
            return Err(UserSidError(format!(
                "GetTokenInformation failed: {}",
                std::io::Error::last_os_error()
            )));
        }

        // SAFETY: `buf` is properly aligned for TOKEN_USER and was filled by Windows.
        let token_user = unsafe { &*(buf.as_ptr().cast::<TOKEN_USER>()) };
        let mut sid_ptr: *mut u16 = ptr::null_mut();
        // SAFETY: `token_user.User.Sid` points into `buf`, which stays alive for this call.
        let ok = unsafe { ConvertSidToStringSidW(token_user.User.Sid, &mut sid_ptr) };
        if ok == 0 || sid_ptr.is_null() {
            return Err(UserSidError(format!(
                "ConvertSidToStringSidW failed: {}",
                std::io::Error::last_os_error()
            )));
        }

        // SAFETY: `sid_ptr` is a NUL-terminated UTF-16 string allocated by LocalAlloc.
        let sid = unsafe {
            let mut len = 0usize;
            while *sid_ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(sid_ptr, len);
            let s = String::from_utf16_lossy(slice);
            LocalFree(sid_ptr.cast());
            s
        };
        Ok(sid)
    })();

    // SAFETY: `token` was opened by OpenProcessToken above.
    unsafe {
        CloseHandle(token);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_pipe_and_lock_names_from_sid() {
        assert_eq!(
            pipe_name_for_sid("S-1-5-21-123-456-789-1001"),
            r"\\.\pipe\usagii-S-1-5-21-123-456-789-1001"
        );
        assert_eq!(
            lock_name_for_sid("S-1-5-21-123-456-789-1001"),
            r"Local\usagii-engine-S-1-5-21-123-456-789-1001"
        );
    }

    #[test]
    fn formats_legacy_lock_name_from_sid() {
        assert_eq!(
            legacy_lock_name_for_sid("S-1-5-21-123-456-789-1001"),
            r"Local\uraura-engine-S-1-5-21-123-456-789-1001"
        );
        assert_ne!(
            legacy_lock_name_for_sid("S-1-5-21-1"),
            lock_name_for_sid("S-1-5-21-1")
        );
    }

    #[cfg(windows)]
    #[test]
    fn named_mutex_exists_tracks_a_live_mutex() {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::CreateMutexW;

        let name = format!(r"Local\usagii-test-mutex-{}", std::process::id());
        assert!(!named_mutex_exists(&name));
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: `wide` is NUL-terminated; the handle is closed below.
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, wide.as_ptr()) };
        assert!(!handle.is_null());
        assert!(named_mutex_exists(&name));
        // SAFETY: `handle` was created above and is released exactly once.
        unsafe {
            CloseHandle(handle);
        }
        assert!(!named_mutex_exists(&name));
    }

    #[cfg(windows)]
    #[test]
    fn resolves_current_windows_user_sid() {
        let sid = current_user_sid().expect("current_user_sid should succeed on Windows");
        assert!(sid.starts_with("S-1-"), "unexpected SID format: {sid}");
    }

    #[cfg(windows)]
    #[test]
    fn process_user_sid_matches_current_user_for_own_pid() {
        let own = process_user_sid(std::process::id()).expect("own process SID");
        assert_eq!(own, current_user_sid().expect("current SID"));
        assert!(process_user_sid(0).is_err());
    }

    #[test]
    fn same_user_requires_an_exact_non_empty_match() {
        assert!(is_same_user("S-1-5-21-1-2-3-1001", "S-1-5-21-1-2-3-1001"));
        assert!(!is_same_user("S-1-5-21-1-2-3-1002", "S-1-5-21-1-2-3-1001"));
        assert!(!is_same_user("S-1-5-18", "S-1-5-21-1-2-3-1001"));
        assert!(!is_same_user("", ""));
    }

    #[test]
    fn sanitizes_dev_instance_and_scopes_pipe_and_lock_names() {
        assert_eq!(sanitize_dev_instance(None), None);
        assert_eq!(sanitize_dev_instance(Some("   ")), None);
        assert_eq!(sanitize_dev_instance(Some("///")), None);
        assert_eq!(
            sanitize_dev_instance(Some("  Feat/My Branch! ")),
            Some("feat-my-branch".to_string())
        );
        let long = "a".repeat(50);
        assert_eq!(sanitize_dev_instance(Some(&long)).map(|s| s.len()), Some(32));

        assert_eq!(
            pipe_name_for_sid_with_instance("S-1-5-21-1", Some("wt1")),
            r"\\.\pipe\usagii-S-1-5-21-1-dev-wt1"
        );
        assert_eq!(
            lock_name_for_sid_with_instance("S-1-5-21-1", Some("wt1")),
            r"Local\usagii-engine-S-1-5-21-1-dev-wt1"
        );
        assert_eq!(
            pipe_name_for_sid_with_instance("S-1-5-21-1", None),
            pipe_name_for_sid("S-1-5-21-1")
        );
    }
}
