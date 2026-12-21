use super::*;

pub(super) fn system_folder() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| String::from(r"C:\Windows")))
    } else {
        PathBuf::from("/etc")
    }
}

pub(super) struct LinkGuard(pub(super) PathBuf);

impl Drop for LinkGuard {
    fn drop(&mut self) {
        let removed = if cfg!(windows) {
            std::fs::remove_dir(&self.0)
        } else {
            std::fs::remove_file(&self.0)
        };
        drop(removed);
    }
}

pub(super) fn link_to(link: &Path, target: &Path) -> bool {
    let made = if cfg!(windows) {
        std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
    } else {
        std::process::Command::new("ln")
            .arg("-s")
            .arg(target)
            .arg(link)
            .output()
    };
    made.is_ok_and(|output| output.status.success())
}
