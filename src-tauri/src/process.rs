//! Starting, pausing and resuming FFmpeg on each platform.

use tokio::process::Command;

/// A command that stays out of the way: no console window, lower priority,
/// nothing to read from, and gone if VidSize drops it.
pub fn command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
    // SVT-AV1 prints its banner past `-loglevel`, which would read as a damaged file.
    cmd.env("SVT_LOG", "1");
    // Inside an AppImage this points at bundled libraries that a system FFmpeg cannot use.
    if std::env::var_os("APPDIR").is_some() {
        cmd.env_remove("LD_LIBRARY_PATH");
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    }
    #[cfg(unix)]
    // SAFETY: nice() is async-signal-safe and touches only the child.
    unsafe {
        cmd.pre_exec(|| {
            libc::nice(5);
            Ok(())
        });
    }
    cmd
}

#[cfg(unix)]
pub fn set_paused(pid: u32, paused: bool) -> Result<(), String> {
    let signal = if paused { libc::SIGSTOP } else { libc::SIGCONT };
    // SAFETY: plain signal to a child that VidSize started and has not reaped.
    if unsafe { libc::kill(pid as libc::pid_t, signal) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error().to_string())
    }
}

#[cfg(windows)]
pub fn set_paused(pid: u32, paused: bool) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SUSPEND_RESUME};

    #[link(name = "ntdll")]
    extern "system" {
        fn NtSuspendProcess(process: HANDLE) -> i32;
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    // SAFETY: the handle is checked, used for one call and closed.
    unsafe {
        let process = OpenProcess(PROCESS_SUSPEND_RESUME, 0, pid);
        if process.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let status = if paused {
            NtSuspendProcess(process)
        } else {
            NtResumeProcess(process)
        };
        CloseHandle(process);
        if status >= 0 {
            Ok(())
        } else {
            Err(format!("Windows refused (0x{status:08x})"))
        }
    }
}
