const ALLOWED_SCHEMES: [&str; 2] = ["https://", "http://"];

pub fn is_openable(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed != url || trimmed.is_empty() {
        return false;
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return false;
    }
    ALLOWED_SCHEMES
        .iter()
        .any(|scheme| trimmed.len() > scheme.len() && trimmed.starts_with(scheme))
}

pub fn open_url(url: &str) -> bool {
    if !is_openable(url) {
        return false;
    }
    spawn(url)
}

#[cfg(target_os = "macos")]
fn spawn(url: &str) -> bool {
    std::process::Command::new("open").arg(url).spawn().is_ok()
}

pub struct ShellExecuteArguments {
    pub operation: Vec<u16>,
    pub file: Vec<u16>,
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn shell_execute_arguments(url: &str) -> ShellExecuteArguments {
    ShellExecuteArguments {
        operation: wide("open"),
        file: wide(url),
    }
}

#[cfg(target_os = "windows")]
const SHELL_EXECUTE_SUCCESS_FLOOR: isize = 32;

#[cfg(target_os = "windows")]
fn spawn(url: &str) -> bool {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let arguments = shell_execute_arguments(url);
    let instance = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            arguments.operation.as_ptr(),
            arguments.file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    instance as isize > SHELL_EXECUTE_SUCCESS_FLOOR
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn(url: &str) -> bool {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_http_and_https_urls_are_openable() {
        assert!(is_openable("https://console.example/mcp-servers"));
        assert!(is_openable("http://localhost:5000/mcp-servers"));
        assert!(!is_openable("file:///etc/passwd"));
        assert!(!is_openable("javascript:alert(1)"));
        assert!(!is_openable("console.example"));
    }

    const SIGN_IN_URL: &str = "https://login.example/authorize?client_id=agent&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A19284%2Fauth%2Fcallback&scope=openid%20profile&nonce=a^b|c%25&prompt=login&code_challenge=x&code_challenge_method=S256";

    fn narrow(wide: &[u16]) -> String {
        let (terminator, text) = wide.split_last().expect("terminated");
        assert_eq!(*terminator, 0, "the wide string must be NUL terminated");
        assert!(!text.contains(&0), "no NUL inside the wide string");
        String::from_utf16(text).expect("utf-16")
    }

    #[test]
    fn a_url_with_many_parameters_reaches_the_shell_intact() {
        let arguments = shell_execute_arguments(SIGN_IN_URL);
        assert_eq!(narrow(&arguments.operation), "open");
        assert_eq!(narrow(&arguments.file), SIGN_IN_URL);
        assert_eq!(SIGN_IN_URL.matches('&').count(), 7);
    }

    #[test]
    fn urls_are_never_handed_to_a_command_interpreter() {
        let source = include_str!("browser.rs");
        let interpreter = format!("\"{}{}\"", "cm", "d");
        assert!(!source.contains(&interpreter));
        assert!(!source.contains(&format!("\"/{}\"", "C")));
    }

    #[test]
    fn a_url_with_a_nul_byte_is_refused() {
        assert!(!is_openable("https://console.example/\u{0}more"));
    }

    #[test]
    fn a_url_carrying_whitespace_or_control_characters_is_refused() {
        assert!(!is_openable(" https://console.example"));
        assert!(!is_openable("https://console.example/a b"));
        assert!(!is_openable("https://console.example\nmore"));
        assert!(!is_openable(""));
        assert!(!is_openable("https://"));
    }
}
