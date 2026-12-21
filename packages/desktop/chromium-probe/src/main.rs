#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    std::process::ExitCode::from(ellmgate_chromium::run(std::ptr::null_mut()) as u8)
}

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    eprintln!("This probe requires the CEF console bootstrap on Windows.");
    std::process::ExitCode::FAILURE
}
