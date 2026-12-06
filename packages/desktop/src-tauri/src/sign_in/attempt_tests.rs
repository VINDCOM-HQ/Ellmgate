use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use desktop_oidc::challenge::ChallengeStep;
use desktop_oidc::refusal::Source;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::timeout;

use super::super::method::SsoSettings;
use super::super::password;
use super::*;

const PROMPTLY: Duration = Duration::from_secs(5);

fn block_on<T>(future: impl Future<Output = T>) -> T {
    match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime.block_on(future),
        Err(failure) => panic!("runtime: {failure}"),
    }
}

async fn free_port() -> u16 {
    match TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await {
        Ok(listener) => listener.local_addr().map_or(0, |address| address.port()),
        Err(_) => 0,
    }
}

async fn port_is_free(port: u16) -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.is_ok()
}

async fn stored_after(attempts: &Attempts, attempt: &Attempt) -> (Result<(), SignInFailure>, bool) {
    let mut stored = false;
    let outcome = attempts
        .commit(attempt, || async {
            stored = true;
            Ok(())
        })
        .await;
    (outcome, stored)
}

async fn waiting_for_the_browser(
    attempts: &Attempts,
    port: u16,
) -> Option<tokio::task::JoinHandle<(Attempt, Result<(), SignInFailure>)>> {
    let bound = crate::oauth_loopback::bind(&format!("http://127.0.0.1:{port}/auth/callback"))
        .await
        .ok()?;
    let attempt = attempts.begin();
    Some(tokio::spawn(async move {
        let outcome = attempt
            .run(async {
                crate::oauth_loopback::wait_for_callback(bound)
                    .await
                    .map(|_| ())
                    .map_err(|_| SignInFailure::Cancelled)
            })
            .await;
        (attempt, outcome)
    }))
}

#[test]
fn signing_out_during_the_browser_wait_ends_it_and_nothing_is_stored() {
    block_on(sign_out_during_browser_wait())
}

async fn sign_out_during_browser_wait() {
    let attempts = Arc::new(Attempts::default());
    let port = free_port().await;
    let Some(waiting) = waiting_for_the_browser(&attempts, port).await else {
        panic!("the loopback port was not bound");
    };
    tokio::task::yield_now().await;
    assert!(!waiting.is_finished());
    drop(attempts.cancel().await);
    let Ok(Ok((attempt, outcome))) = timeout(PROMPTLY, waiting).await else {
        panic!("the browser wait outlived the sign-out");
    };
    assert_eq!(outcome, Err(SignInFailure::Cancelled));
    let (committed, stored) = stored_after(&attempts, &attempt).await;
    assert_eq!(committed, Err(SignInFailure::Cancelled));
    assert!(!stored);
}

#[test]
fn cancelling_a_sign_in_releases_its_loopback_port() {
    block_on(cancel_releases_port())
}

async fn cancel_releases_port() {
    let attempts = Attempts::default();
    let port = free_port().await;
    let Some(waiting) = waiting_for_the_browser(&attempts, port).await else {
        panic!("the loopback port was not bound");
    };
    tokio::task::yield_now().await;
    assert!(!port_is_free(port).await);
    drop(attempts.cancel().await);
    assert!(timeout(PROMPTLY, waiting).await.is_ok());
    assert!(port_is_free(port).await);
    assert!(
        TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .is_err()
    );
}

#[test]
fn a_restarted_sign_in_supersedes_the_old_one_and_reuses_its_port() {
    block_on(restart_reuses_port())
}

async fn restart_reuses_port() {
    let attempts = Attempts::default();
    let port = free_port().await;
    let Some(first) = waiting_for_the_browser(&attempts, port).await else {
        panic!("the loopback port was not bound");
    };
    tokio::task::yield_now().await;
    let second = attempts.begin();
    let Ok(Ok((superseded, outcome))) = timeout(PROMPTLY, first).await else {
        panic!("the superseded sign-in kept waiting");
    };
    assert_eq!(outcome, Err(SignInFailure::Cancelled));
    assert!(!superseded.is_current());
    assert!(second.is_current());
    assert!(port_is_free(port).await);
}

fn hanging_console_settings(port: u16) -> SsoSettings {
    SsoSettings {
        discovery_url: format!("http://127.0.0.1:{port}/.well-known/openid-configuration"),
        client_id: String::from("ellmgate-desktop"),
        scopes: vec![String::from("openid")],
        tenant_id: None,
        provider: None,
        source: Source::Community,
        token_exchange: None,
    }
}

async fn hanging_console() -> Option<(u16, oneshot::Receiver<()>, tokio::task::JoinHandle<()>)> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.ok()?;
    let port = listener.local_addr().ok()?.port();
    let (reached, reached_rx) = oneshot::channel();
    let console = tokio::spawn(async move {
        let mut held = Vec::new();
        let mut reached = Some(reached);
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
            if let Some(signal) = reached.take() {
                let _ = signal.send(());
            }
        }
    });
    Some((port, reached_rx, console))
}

#[test]
fn signing_out_during_a_password_sign_in_ends_it_and_nothing_is_stored() {
    block_on(sign_out_during_password_sign_in())
}

async fn sign_out_during_password_sign_in() {
    let Some((port, reached, console)) = hanging_console().await else {
        panic!("the console stand-in did not start");
    };
    let attempts = Arc::new(Attempts::default());
    let attempt = attempts.begin();
    let pending = tokio::spawn(async move {
        let settings = hanging_console_settings(port);
        let step = ChallengeStep::Password {
            username: "ada@example.com",
            password: "correct horse battery staple",
        };
        let outcome = attempt
            .run(password::challenge(&settings, &step))
            .await
            .map(|_| ());
        (attempt, outcome)
    });
    assert!(timeout(PROMPTLY, reached).await.is_ok());
    assert!(!pending.is_finished());
    drop(attempts.cancel().await);
    let Ok(Ok((attempt, outcome))) = timeout(PROMPTLY, pending).await else {
        panic!("the password sign-in outlived the sign-out");
    };
    assert_eq!(outcome, Err(SignInFailure::Cancelled));
    let (committed, stored) = stored_after(&attempts, &attempt).await;
    assert_eq!(committed, Err(SignInFailure::Cancelled));
    assert!(!stored);
    console.abort();
}

#[test]
fn a_sign_out_waits_for_a_hand_off_already_under_way_so_it_can_undo_it() {
    block_on(sign_out_waits_for_hand_off())
}

async fn sign_out_waits_for_hand_off() {
    let attempts = Arc::new(Attempts::default());
    let attempt = attempts.begin();
    let (entered, entered_rx) = oneshot::channel();
    let (release, release_rx) = oneshot::channel::<()>();
    let committing = {
        let attempts = Arc::clone(&attempts);
        tokio::spawn(async move {
            attempts
                .commit(&attempt, || async move {
                    let _ = entered.send(());
                    let _ = release_rx.await;
                    Ok(())
                })
                .await
        })
    };
    assert!(timeout(PROMPTLY, entered_rx).await.is_ok());
    let signing_out = {
        let attempts = Arc::clone(&attempts);
        tokio::spawn(async move {
            drop(attempts.cancel().await);
        })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!signing_out.is_finished());
    let _ = release.send(());
    assert!(matches!(
        timeout(PROMPTLY, committing).await,
        Ok(Ok(Ok(())))
    ));
    assert!(timeout(PROMPTLY, signing_out).await.is_ok());
}

#[test]
fn a_current_attempt_commits_and_runs_its_work() {
    block_on(current_commits())
}

async fn current_commits() {
    let attempts = Attempts::default();
    let attempt = attempts.begin();
    let outcome = attempt.run(async { Ok(7) }).await;
    assert_eq!(outcome, Ok(7));
    let (committed, stored) = stored_after(&attempts, &attempt).await;
    assert_eq!(committed, Ok(()));
    assert!(stored);
}
