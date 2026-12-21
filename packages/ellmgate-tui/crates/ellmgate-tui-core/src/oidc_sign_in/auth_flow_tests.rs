use std::collections::VecDeque;
use std::net::Ipv4Addr;
use std::sync::PoisonError;
use std::time::Duration;

use crate::enterprise::{LoginFreshness, SignInPrompt};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

use super::*;
use crate::oidc_sign_in::device::tests::{FakePacer, config, recorder};
use crate::oidc_sign_in::fake_idp::{self, FakeIdp, Reply, Script};
use crate::oidc_sign_in::flow::{DeviceReason, INVALID_SETTING, Surroundings};
use crate::oidc_sign_in::loopback::PORTS_BUSY;

const LOCAL: Surroundings = Surroundings {
    ssh: false,
    display: true,
    browser_opener: true,
};

async fn approving_idp() -> FakeIdp {
    let idp = FakeIdp::start(Script {
        device_endpoint: true,
        device: Reply::pending(),
        token: VecDeque::new(),
    })
    .await;
    let base = idp.base.clone();
    idp.replace_script(
        fake_idp::device_authorization(&base, 900, 5),
        VecDeque::from([fake_idp::granted(&fake_idp::good_claims(&base))]),
    );
    idp
}

async fn held_ports(count: usize) -> (Vec<TcpListener>, Vec<u16>) {
    let mut held = Vec::new();
    for _ in 0..count {
        if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await {
            held.push(listener);
        }
    }
    let ports = held
        .iter()
        .filter_map(|listener| listener.local_addr().ok())
        .map(|address| address.port())
        .collect();
    (held, ports)
}

async fn free_port() -> u16 {
    let (held, ports) = held_ports(1).await;
    drop(held);
    ports[0]
}

fn opens(result: bool) -> impl Fn(&str) -> bool + Send + Sync {
    move |_| result
}

fn browser_callback(port: u16, opened: bool) -> impl Fn(&str) -> bool + Send + Sync {
    move |_| {
        tokio::spawn(async move {
            let mut stream = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                .await
                .expect("bound callback listener");
            stream
                .write_all(
                    b"GET /auth/callback?error=access_denied HTTP/1.1\r\nHost: localhost\r\n\r\n",
                )
                .await
                .expect("deliver browser callback");
        });
        opened
    }
}

async fn sign_in(
    idp: &FakeIdp,
    setting: Option<&str>,
    surroundings: Surroundings,
    ports: &[u16],
    open: &(dyn Fn(&str) -> bool + Send + Sync),
) -> (Result<UserTokens, String>, Vec<SignInPrompt>) {
    let (callback, seen) = recorder();
    let pacer = FakePacer::new();
    let mut settings = config(&idp.base);
    settings.redirect_uri = format!("http://127.0.0.1:{}/auth/callback", ports[0]);
    let environment = LoginEnvironment {
        setting: setting.map(str::to_string),
        surroundings,
        ports,
        pacer: &pacer,
        open_browser: open,
    };
    let outcome = tokio::time::timeout(
        Duration::from_secs(15),
        login_with(&settings, LoginFreshness::Standard, callback, environment),
    )
    .await
    .expect("sign-in fixture must complete");
    let prompts = seen.lock().unwrap_or_else(PoisonError::into_inner).clone();
    (outcome, prompts)
}

fn device_reason(prompts: &[SignInPrompt]) -> Option<String> {
    match prompts {
        [SignInPrompt::DeviceCode(prompt)] => Some(prompt.reason.clone()),
        _ => None,
    }
}

#[tokio::test]
async fn an_invalid_setting_fails_closed_before_contacting_the_identity_provider() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let (outcome, prompts) = sign_in(&idp, Some("browser"), LOCAL, &[port], &opens(true)).await;
    assert_eq!(outcome.err(), Some(String::from(INVALID_SETTING)));
    assert!(prompts.is_empty());
    assert!(idp.requests("/.well-known/openid-configuration").is_empty());
}

#[tokio::test]
async fn auto_over_ssh_signs_in_with_a_device_code() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let ssh = Surroundings { ssh: true, ..LOCAL };
    let (outcome, prompts) = sign_in(&idp, None, ssh, &[port], &opens(true)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(
        device_reason(&prompts),
        Some(DeviceReason::Ssh.explanation().to_string())
    );
}

#[tokio::test]
async fn auto_without_a_display_signs_in_with_a_device_code() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let headless = Surroundings {
        display: false,
        ..LOCAL
    };
    let (outcome, prompts) = sign_in(&idp, Some("auto"), headless, &[port], &opens(true)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(
        device_reason(&prompts),
        Some(DeviceReason::NoBrowser.explanation().to_string())
    );
}

#[tokio::test]
async fn auto_with_every_loopback_port_busy_signs_in_with_a_device_code() {
    let idp = approving_idp().await;
    let (held, ports) = held_ports(3).await;
    let (outcome, prompts) = sign_in(&idp, None, LOCAL, &ports, &opens(true)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(
        device_reason(&prompts),
        Some(DeviceReason::PortsBusy.explanation().to_string())
    );
    drop(held);
}

#[tokio::test]
async fn auto_falls_back_to_a_device_code_when_the_browser_cannot_be_launched() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let (outcome, prompts) = sign_in(&idp, None, LOCAL, &[port], &opens(false)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    let [
        SignInPrompt::Browser { .. },
        SignInPrompt::DeviceCode(prompt),
    ] = prompts.as_slice()
    else {
        panic!("expected the browser prompt then a device prompt, got {prompts:?}");
    };
    assert_eq!(prompt.reason, DeviceReason::BrowserFailed.explanation());
}

#[tokio::test]
async fn auto_on_a_local_desktop_opens_the_browser_on_the_bound_port() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let (outcome, prompts) =
        sign_in(&idp, None, LOCAL, &[port], &browser_callback(port, true)).await;
    assert_eq!(
        outcome.err(),
        Some(String::from("sign-in was rejected: access_denied"))
    );
    let [SignInPrompt::Browser { url }] = prompts.as_slice() else {
        panic!("expected one browser prompt, got {prompts:?}");
    };
    let redirect = format!("127.0.0.1%3A{port}%2Fauth%2Fcallback");
    assert!(url.contains(&redirect), "{url}");
    assert!(idp.requests("/device").is_empty());
}

#[tokio::test]
async fn explicit_device_skips_the_browser_on_a_local_desktop() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let (outcome, prompts) = sign_in(&idp, Some("device"), LOCAL, &[port], &opens(true)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(
        device_reason(&prompts),
        Some(DeviceReason::Requested.explanation().to_string())
    );
}

#[tokio::test]
async fn explicit_loopback_reports_busy_ports_instead_of_falling_back() {
    let idp = approving_idp().await;
    let (held, ports) = held_ports(3).await;
    let ssh = Surroundings { ssh: true, ..LOCAL };
    let (outcome, prompts) = sign_in(&idp, Some("loopback"), ssh, &ports, &opens(true)).await;
    assert_eq!(outcome.err(), Some(String::from(PORTS_BUSY)));
    assert!(prompts.is_empty());
    assert!(idp.requests("/device").is_empty());
    drop(held);
}

#[tokio::test]
async fn explicit_loopback_keeps_waiting_when_the_browser_cannot_be_launched() {
    let idp = approving_idp().await;
    let port = free_port().await;
    let (outcome, prompts) = sign_in(
        &idp,
        Some("loopback"),
        LOCAL,
        &[port],
        &browser_callback(port, false),
    )
    .await;
    assert_eq!(
        outcome.err(),
        Some(String::from("sign-in was rejected: access_denied"))
    );
    assert!(matches!(prompts.as_slice(), [SignInPrompt::Browser { .. }]));
    assert!(idp.requests("/device").is_empty());
}
