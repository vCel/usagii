//! Shell <-> engine lifetime coupling: "no shell = no engine".
//!
//! The shell owns one anonymous Win32 Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
//! Every engine the supervisor attaches to (spawned or reattached) is assigned to it, so when
//! the shell process ends for any reason (normal exit, crash, Task Manager) the kernel closes the
//! job handle and terminates the engine and its whole descendant tree (harness CLIs included).
//! The reverse direction ("no engine = no shell") is enforced in `lib.rs` via [`wait_for_exit`].

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SET_QUOTA, PROCESS_SYNCHRONIZE,
    PROCESS_TERMINATE,
};

/// Kill-on-close job owned by the shell process for its whole lifetime.
///
/// The handle is intentionally never closed before process exit: closing it is what kills the
/// engine, and the kernel does that for us when the shell dies.
pub struct EngineJob {
    handle: OwnedHandle,
}

// SAFETY: a job object handle is a kernel handle usable from any thread; the API calls made on
// it (`AssignProcessToJobObject`) are thread-safe, and the handle is only dropped at exit.
unsafe impl Send for EngineJob {}
unsafe impl Sync for EngineJob {}

impl EngineJob {
    /// Creates the job. Returns an error string if the kernel refuses (then coupling is degraded
    /// to the window-close quit path only).
    pub fn new() -> Result<Self, String> {
        // SAFETY: null attributes/name create an anonymous job; a non-null result is owned.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(format!("CreateJobObjectW failed: {}", std::io::Error::last_os_error()));
        }
        // SAFETY: `raw` is a fresh, owned, non-null handle.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        // SAFETY: zeroed is a valid initial value for this plain C struct.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `info` is a live, correctly sized struct for this information class.
        let ok = unsafe {
            SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(info).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(format!(
                "SetInformationJobObject failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Self { handle })
    }

    /// Binds `pid` (and every process it creates from now on) to the shell's lifetime.
    /// Re-assigning a process that is already in this job succeeds.
    pub fn bind(&self, pid: u32) -> Result<(), String> {
        // SAFETY: a non-null OpenProcess result is a newly owned handle.
        let process = unsafe {
            let raw = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if raw.is_null() {
                return Err(format!("OpenProcess({pid}) failed: {}", std::io::Error::last_os_error()));
            }
            OwnedHandle::from_raw_handle(raw)
        };
        // SAFETY: both handles are valid for the duration of the call.
        let ok = unsafe { AssignProcessToJobObject(self.handle.as_raw_handle(), process.as_raw_handle()) };
        if ok == 0 {
            return Err(format!(
                "AssignProcessToJobObject({pid}) failed: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}

/// Blocks the calling thread until process `pid` exits. Returns immediately (`Ok`) only when the
/// process has exited (including `ERROR_INVALID_PARAMETER` when the PID no longer exists); OS
/// errors such as `ERROR_ACCESS_DENIED` return `Err` so callers do not mistake a live process for
/// a dead one. Run it on a blocking thread, never on the async runtime.
pub fn wait_for_exit(pid: u32) -> Result<(), String> {
    const ERROR_INVALID_PARAMETER: i32 = 87;
    // SAFETY: a non-null OpenProcess result is a newly owned handle.
    let process = unsafe {
        let raw = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if raw.is_null() {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER) {
                return Ok(());
            }
            return Err(format!("OpenProcess({pid}) failed: {err}"));
        }
        OwnedHandle::from_raw_handle(raw)
    };
    // SAFETY: the handle stays owned and valid for the whole wait.
    match unsafe { WaitForSingleObject(process.as_raw_handle(), INFINITE) } {
        WAIT_OBJECT_0 => Ok(()),
        _ => Err(std::io::Error::last_os_error().to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{Duration, Instant};

    fn alive(pid: u32) -> bool {
        // SAFETY: probe-only handle, closed via OwnedHandle.
        unsafe {
            let raw = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if raw.is_null() {
                return false;
            }
            let h = OwnedHandle::from_raw_handle(raw);
            WaitForSingleObject(h.as_raw_handle(), 0) != WAIT_OBJECT_0
        }
    }

    #[test]
    fn dropping_the_job_kills_bound_processes() {
        let job = EngineJob::new().expect("job");
        let mut child = Command::new("cmd.exe")
            .args(["/d", "/c", "ping -n 30 127.0.0.1 > nul"])
            .spawn()
            .expect("spawn");
        let pid = child.id();
        job.bind(pid).expect("bind");
        job.bind(pid).expect("rebind is idempotent");
        assert!(alive(pid));
        drop(job); // what the kernel does when the shell process dies
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive(pid), "bound process must die with the job");
        let _ = child.wait();
    }

    #[test]
    fn wait_for_exit_returns_when_the_process_ends() {
        let mut child = Command::new("cmd.exe").args(["/d", "/c", "exit 0"]).spawn().expect("spawn");
        let pid = child.id();
        wait_for_exit(pid).expect("wait");
        let _ = child.wait();
        assert!(wait_for_exit(pid).is_ok(), "a gone pid returns immediately");
    }
}
