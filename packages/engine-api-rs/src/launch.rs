pub const SERVER_USERNAME: &str = "ellmgate";
pub const SERVER_USERNAME_ENV: &str = "ELLMGATE_SERVER_USERNAME";
pub const SERVER_PASSWORD_ENV: &str = "ELLMGATE_SERVER_PASSWORD";
pub const SERVER_PASSWORD_BYTES: usize = 24;
pub const LOOPBACK_HOST: &str = "127.0.0.1";
pub const TCP_SERVE_ARGUMENTS: [&str; 5] = ["serve", "--hostname", LOOPBACK_HOST, "--port", "0"];
pub const ANNOUNCE_PREFIX: &str = "ellmgate engine listening on ";
pub const UNIX_ANNOUNCE_PREFIX: &str = "ellmgate engine listening on unix:";

const TCP_ANNOUNCE_PREFIX: &str = "ellmgate engine listening on http://127.0.0.1:";
const MAX_PORT_DIGITS: usize = 5;

pub fn launch_password(random: [u8; SERVER_PASSWORD_BYTES]) -> String {
    random.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn announce_line(address: &str) -> String {
    format!("{ANNOUNCE_PREFIX}{address}")
}

pub fn listening_port(line: &str) -> Option<u16> {
    let line = line
        .strip_suffix("\r\n")
        .or_else(|| line.strip_suffix('\n'))
        .or_else(|| line.strip_suffix('\r'))
        .unwrap_or(line);
    let digits = line.strip_prefix(TCP_ANNOUNCE_PREFIX)?;
    if digits.is_empty()
        || digits.starts_with('0')
        || digits.len() > MAX_PORT_DIGITS
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    digits.parse::<u16>().ok().filter(|port| *port != 0)
}

pub fn loopback_url(port: u16) -> String {
    format!("http://{LOOPBACK_HOST}:{port}")
}
