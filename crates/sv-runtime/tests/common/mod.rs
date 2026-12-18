use std::time::Duration;
use tokio::time::{sleep, timeout};

#[cfg(unix)]
pub fn gone(pid: u32) -> bool {
    // Signal zero tests existence without changing the process.
    if unsafe { libc::kill(pid as i32, 0) } == 0 {
        return false;
    }
    assert_eq!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(libc::ESRCH)
    );
    true
}

#[cfg(windows)]
pub fn gone(pid: u32) -> bool {
    use windows_sys::Win32::{Foundation::*, System::Threading::*};
    // SAFETY: open a wait-only handle and close it immediately after polling.
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            assert_eq!(GetLastError(), ERROR_INVALID_PARAMETER);
            return true;
        }
        let status = WaitForSingleObject(handle, 0);
        CloseHandle(handle);
        assert_ne!(status, WAIT_FAILED);
        status == WAIT_OBJECT_0
    }
}

pub async fn assert_gone(pid: u32) {
    timeout(Duration::from_secs(3), async {
        while !gone(pid) {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("PID {pid} survived"));
}
