use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, AtomicUsize, Ordering},
    },
    time::Duration,
};

use reqwest::Url;
use tauri::{AppHandle, Webview, webview::PlatformWebview};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL, ICoreWebView2_22,
    },
    WebResourceRequestedEventHandler, take_pwstr,
};
use windows_core::{Interface, PWSTR, w};

use crate::project_preview_policy::NavigationPolicy;

const EXIT_IDLE: u8 = 0;
const EXIT_WAITING: u8 = 1;
const EXIT_READY: u8 = 2;

#[derive(Default)]
pub(super) struct PreviewProfiles {
    profiles: Mutex<HashMap<String, tempfile::TempDir>>,
    pending: Arc<AtomicUsize>,
    shutdown: Arc<AtomicU8>,
}

impl PreviewProfiles {
    pub(super) fn track(&self, label: &str, profile: tempfile::TempDir) {
        let mut profiles = self
            .profiles
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.pending.fetch_add(1, Ordering::AcqRel);
        profiles.insert(label.to_string(), profile);
    }

    pub(super) fn release(&self, label: &str) {
        let profile = self
            .profiles
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(label);
        if let Some(profile) = profile {
            self.dispose(profile);
        }
    }

    pub(super) fn release_all(&self) {
        let mut profiles = self
            .profiles
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (_, profile) in profiles.drain() {
            self.dispose(profile);
        }
    }

    fn dispose(&self, profile: tempfile::TempDir) {
        let pending = Arc::clone(&self.pending);
        tauri::async_runtime::spawn(async move {
            for _ in 0..12 {
                match std::fs::remove_dir_all(profile.path()) {
                    Ok(()) => break,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                    Err(_) => tokio::time::sleep(Duration::from_millis(150)).await,
                }
            }
            drop(profile);
            pending.fetch_sub(1, Ordering::AcqRel);
        });
    }

    pub(super) fn defer_exit(&self, app: &AppHandle, code: Option<i32>) -> bool {
        if code == Some(tauri::RESTART_EXIT_CODE) || self.pending.load(Ordering::Acquire) == 0 {
            return false;
        }
        match self.shutdown.compare_exchange(
            EXIT_IDLE,
            EXIT_WAITING,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => {
                let app = app.clone();
                let pending = Arc::clone(&self.pending);
                let shutdown = Arc::clone(&self.shutdown);
                super::close_with_main(&app);
                tauri::async_runtime::spawn(async move {
                    let _ = tokio::time::timeout(Duration::from_secs(2), async {
                        while pending.load(Ordering::Acquire) > 0 {
                            tokio::time::sleep(Duration::from_millis(25)).await;
                        }
                    })
                    .await;
                    shutdown.store(EXIT_READY, Ordering::Release);
                    app.exit(code.unwrap_or(0));
                });
                true
            }
            Err(EXIT_WAITING) => true,
            Err(_) => false,
        }
    }
}

fn install(platform: PlatformWebview, policy: NavigationPolicy) -> windows_core::Result<()> {
    let environment = platform.environment();
    unsafe {
        let webview = platform.controller().CoreWebView2()?;
        let document_filter: ICoreWebView2_22 = webview.cast()?;
        document_filter.AddWebResourceRequestedFilterWithRequestSourceKinds(
            w!("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;

        let mut token = 0;
        webview.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, event| {
                let Some(event) = event else { return Ok(()) };
                let allowed = event
                    .Request()
                    .ok()
                    .and_then(|request| {
                        let mut raw = PWSTR::null();
                        request.Uri(&mut raw).ok()?;
                        Url::parse(&take_pwstr(raw)).ok()
                    })
                    .is_some_and(|target| policy.allows(&target));

                if !allowed {
                    let response = environment.CreateWebResourceResponse(
                        None,
                        403,
                        w!("Forbidden"),
                        w!(""),
                    )?;
                    event.SetResponse(&response)?;
                }
                Ok(())
            })),
            &mut token,
        )
    }
}

pub(super) async fn attach_document_filter(window: &Webview, policy: NavigationPolicy) -> bool {
    let (send, receive) = tokio::sync::oneshot::channel();
    if window
        .with_webview(move |platform| {
            let _ = send.send(install(platform, policy).is_ok());
        })
        .is_err()
    {
        return false;
    }
    matches!(
        tokio::time::timeout(std::time::Duration::from_secs(5), receive).await,
        Ok(Ok(true)),
    )
}
