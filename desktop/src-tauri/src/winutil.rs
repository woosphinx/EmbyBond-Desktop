//! Small Windows-only helpers: Job Object for child lifetime, Credential
//! Manager for the Clash controller secret, and current-user Run key autostart.

#![cfg(windows)]

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::ptr;

use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
use windows_sys::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// A Job Object configured with KILL_ON_JOB_CLOSE. When the handle is closed
/// (including when this process dies), every child assigned to it is killed,
/// so crashed or killed desktop instances never leave orphan cores behind.
pub struct Job {
    handle: isize,
}

unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    pub fn new() -> Option<Job> {
        unsafe {
            let h = CreateJobObjectW(ptr::null(), ptr::null());
            if h.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                CloseHandle(h);
                return None;
            }
            Some(Job { handle: h as isize })
        }
    }

    /// Assigns a raw process handle (e.g. `Child::as_raw_handle()`).
    pub fn assign(&self, process_handle: *mut core::ffi::c_void) -> bool {
        unsafe { AssignProcessToJobObject(self.handle as _, process_handle) != 0 }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        if self.handle != 0 {
            unsafe {
                CloseHandle(self.handle as _);
            }
        }
    }
}

const CRED_TARGET: &str = "EmbyBondDesktop/clash-controller-secret";

/// Stores the controller secret in the current user's Windows Credential
/// Manager (generic credential). Returns false when the API call fails.
pub fn cred_save_secret(secret: &str) -> bool {
    let target = wide(CRED_TARGET);
    let user = wide("embybond-desktop");
    let mut blob = secret.as_bytes().to_vec();
    let cred = CREDENTIALW {
        Flags: 0,
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_ptr() as *mut u16,
        Comment: ptr::null_mut(),
        LastWritten: FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 },
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        AttributeCount: 0,
        Attributes: ptr::null_mut(),
        TargetAlias: ptr::null_mut(),
        UserName: user.as_ptr() as *mut u16,
    };
    unsafe { CredWriteW(&cred, 0) != 0 }
}

pub fn cred_load_secret() -> Option<String> {
    let target = wide(CRED_TARGET);
    let mut pcred: *mut CREDENTIALW = ptr::null_mut();
    unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut pcred) == 0 || pcred.is_null() {
            return None;
        }
        let c = &*pcred;
        let s = if c.CredentialBlobSize > 0 && !c.CredentialBlob.is_null() {
            let slice = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize);
            String::from_utf8_lossy(slice).into_owned()
        } else {
            String::new()
        };
        CredFree(pcred as *const core::ffi::c_void);
        Some(s)
    }
}

pub fn cred_delete_secret() -> bool {
    let target = wide(CRED_TARGET);
    unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) != 0 }
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "EmbyBondDesktop";

/// Registers/removes the current-user Run entry launching `exe --minimized`.
pub fn set_autostart(enabled: bool, exe: &std::path::Path) -> bool {
    let mut cmd = std::process::Command::new("reg.exe");
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if enabled {
        let quoted = format!("\"{}\" --minimized", exe.display());
        cmd.args(["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", &quoted, "/f"]);
    } else {
        cmd.args(["delete", RUN_KEY, "/v", RUN_VALUE, "/f"]);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    match cmd.output() {
        Ok(o) => o.status.success() || !enabled,
        Err(_) => false,
    }
}