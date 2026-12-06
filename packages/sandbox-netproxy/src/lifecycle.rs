use std::time::Duration;
use tokio::sync::watch;

const POLL_INTERVAL: Duration = Duration::from_secs(1);

pub type ShutdownRx = watch::Receiver<bool>;

pub fn install(parent_pid: u32) -> ShutdownRx {
    let (tx, rx) = watch::channel(false);

    {
        let tx = tx.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(POLL_INTERVAL).await;
                if !parent_alive(parent_pid) {
                    tracing::info!(parent_pid, "parent process gone; shutting down");
                    let _ = tx.send(true);
                    return;
                }
            }
        });
    }

    {
        let tx = tx.clone();
        tokio::spawn(async move {
            if let Err(e) = tokio::signal::ctrl_c().await {
                tracing::warn!(error = %e, "failed to install ctrl_c handler");
                return;
            }
            tracing::info!("received ctrl-c; shutting down");
            let _ = tx.send(true);
        });
    }

    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut term = match signal(SignalKind::terminate()) {
                Ok(s) => s,
                Err(e) => {
                    tracing::warn!(error = %e, "failed to install SIGTERM handler");
                    return;
                }
            };
            if term.recv().await.is_some() {
                tracing::info!("received SIGTERM; shutting down");
                let _ = tx.send(true);
            }
        });
    }

    rx
}

pub fn parent_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        if pid > (i32::MAX as u32) {
            return false;
        }
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        if rc == 0 {
            return true;
        }
        let err = std::io::Error::last_os_error().raw_os_error();
        matches!(err, Some(libc::EPERM))
    }
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{CloseHandle, FALSE};
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) {
                Ok(h) => {
                    let _ = CloseHandle(h);
                    true
                }
                Err(_) => false,
            }
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_process_is_alive() {
        let me = std::process::id();
        assert!(parent_alive(me));
    }

    #[test]
    fn nonexistent_pid_is_dead() {
        assert!(!parent_alive(u32::MAX - 1));
    }
}
