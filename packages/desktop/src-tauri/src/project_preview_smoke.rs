use std::{
    collections::HashSet,
    error::Error,
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpListener},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::*;

type TestResult<T = ()> = Result<T, Box<dyn Error + Send + Sync>>;

const LOAD_LIMIT: Duration = Duration::from_secs(8);
const PAGE: &str = r#"<!doctype html>
<html><title>Approved Preview Fixture</title><body style="margin:0;min-height:1800px;background:#23a45f">approved preview</body>
<script>
const invoke = window.__TAURI_INTERNALS__?.invoke;
const report = (result) => fetch('/ipc-' + result + location.pathname);
if (invoke) {
  invoke("render_markdown_html", {markdown: "preview smoke"}).then(
    () => report("executed"),
    (reason) => report(String(reason).includes("not allowed") ? "denied" : "error"),
  );
} else {
  report("unavailable");
}
</script></html>"#;

struct Site {
    address: SocketAddr,
    paths: Arc<Mutex<HashSet<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl Site {
    fn start(redirect: Option<SocketAddr>) -> TestResult<Self> {
        let network_fixture = cfg!(target_os = "linux")
            && std::env::var("ELLMGATE_PREVIEW_PUBLIC_SMOKE").as_deref() == Ok("internal-dns");
        let bind = if network_fixture {
            "0.0.0.0:0"
        } else {
            "127.0.0.1:0"
        };
        let listener = TcpListener::bind(bind)?;
        let address = SocketAddr::from(([127, 0, 0, 1], listener.local_addr()?.port()));
        listener.set_nonblocking(true)?;
        let paths = Arc::new(Mutex::new(HashSet::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let worker = {
            let paths = Arc::clone(&paths);
            let stop = Arc::clone(&stop);
            thread::spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    };
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                    let mut request = String::new();
                    if BufReader::new(&stream).read_line(&mut request).is_err() {
                        continue;
                    }
                    let Some(path) = request.split_whitespace().nth(1) else {
                        continue;
                    };
                    let absolute = Url::parse(path).ok();
                    let path = absolute.as_ref().map_or(path, Url::path);
                    if let Ok(mut seen) = paths.lock() {
                        seen.insert(path.to_string());
                    }
                    let status = match (path, redirect) {
                        ("/leave", Some(target)) => {
                            format!("302 Found\r\nLocation: http://{target}/redirected")
                        }
                        ("/local-redirect", _) => {
                            String::from("302 Found\r\nLocation: /redirect-ok")
                        }
                        _ => String::from("200 OK"),
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status}\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}",
                        PAGE.len()
                    );
                }
            })
        };
        Ok(Self {
            address,
            paths,
            stop,
            worker: Some(worker),
        })
    }

    fn url(&self, path: &str) -> TestResult<Url> {
        Ok(Url::parse(&format!("http://{}{path}", self.address))?)
    }

    fn saw(&self, path: &str) -> bool {
        self.paths.lock().is_ok_and(|paths| paths.contains(path))
    }
}

impl Drop for Site {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

async fn wait_until(mut predicate: impl FnMut() -> bool) -> TestResult {
    tokio::time::timeout(LOAD_LIMIT, async {
        while !predicate() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await?;
    Ok(())
}

async fn evaluate(window: &Webview, script: &str) -> TestResult<String> {
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    window.eval_with_callback(script, move |value| {
        let _ = send.try_send(value);
    })?;
    tokio::time::timeout(LOAD_LIMIT, receive.recv())
        .await?
        .ok_or_else(|| "No native webview evaluation result".into())
}

const INITIAL_BOUNDS: ProjectPreviewBounds = ProjectPreviewBounds {
    x: 160,
    y: 95,
    width: 420,
    height: 270,
};
const RESIZED_BOUNDS: ProjectPreviewBounds = ProjectPreviewBounds {
    x: 120,
    y: 125,
    width: 380,
    height: 210,
};

async fn verify_bounds(view: &Webview, expected: ProjectPreviewBounds) -> TestResult {
    let scale = view.window().scale_factor()?;
    #[cfg(windows)]
    let actual = view.bounds()?;
    #[cfg(target_os = "linux")]
    let actual = {
        use gtk::prelude::*;
        let (send, receive) = tokio::sync::oneshot::channel();
        view.with_webview(move |native| {
            let gtk = native.inner();
            let actual = gtk.parent().and_then(|parent| {
                let (x, y) = gtk.translate_coordinates(&parent, 0, 0)?;
                let size = gtk.allocation();
                Some(Rect {
                    position: tauri::LogicalPosition::new(x, y).into(),
                    size: tauri::LogicalSize::new(size.width(), size.height()).into(),
                })
            });
            let _ = send.send(actual);
        })?;
        tokio::time::timeout(LOAD_LIMIT, receive)
            .await??
            .ok_or("Preview widget has no native allocation")?
    };
    let pos = actual.position.to_physical::<i32>(scale);
    let size = actual.size.to_physical::<u32>(scale);
    if (pos.x, pos.y, size.width, size.height)
        != (expected.x, expected.y, expected.width, expected.height)
    {
        return Err(
            format!("Expected a preview pane at {expected:?}, got {pos:?}, {size:?}").into(),
        );
    }
    Ok(())
}

async fn verify_snapshot(preview: &Webview) -> TestResult {
    let (send, receive) = tokio::sync::oneshot::channel();
    super::snapshot::begin_snapshot(preview, send)?;
    let bytes = tokio::time::timeout(LOAD_LIMIT, receive)
        .await??
        .ok_or("No native screenshot returned for the active preview")?;
    let image = tauri::image::Image::from_bytes(&bytes)?;
    if (image.width(), image.height()) != (RESIZED_BOUNDS.width, RESIZED_BOUNDS.height) {
        return Err(format!(
            "Wrong snapshot viewport size: {}x{}",
            image.width(),
            image.height()
        )
        .into());
    }
    let pixel = ((image.height() / 2) * image.width() + image.width() / 2) as usize * 4;
    let expected = [35, 164, 95, 255_u8];
    if !image.rgba()[pixel..pixel + 4]
        .iter()
        .zip(expected)
        .all(|(value, target)| value.abs_diff(target) <= 8)
    {
        return Err("Snapshot did not contain the approved page's visible content".into());
    }

    place_preview(preview, None).await?;
    let (send, receive) = tokio::sync::oneshot::channel();
    super::snapshot::begin_snapshot(preview, send)?;
    let hidden = tokio::time::timeout(LOAD_LIMIT, receive).await??;
    if hidden.is_some() {
        return Err("A hidden preview could still be captured".into());
    }
    place_preview(
        preview,
        RESIZED_BOUNDS.clamped(preview.window().inner_size()?),
    )
    .await?;
    eprintln!(
        "Snapshot contained only the visible viewport of the loaded page. Hidden capture was denied."
    );
    Ok(())
}

async fn verify_diagnostics(preview: &Webview) -> TestResult {
    let output = evaluate(preview, PAGE_DETAILS).await?;
    let details: ProjectPreviewDetails = serde_json::from_str(&output)?;
    if details.title != "Approved Preview Fixture"
        || !matches!(details.ready_state.as_str(), "interactive" | "complete")
        || !details.text.contains("approved preview")
        || details.text.len() > 3200
    {
        return Err("Read-only diagnostics did not match the rendered preview".into());
    }
    Ok(())
}

async fn check_preview(main: &WebviewWindow, approved: &Site, other: &Site) -> TestResult {
    wait_until(|| approved.saw("/ipc-executed/acl-main")).await?;
    let initial = INITIAL_BOUNDS
        .clamped(main.inner_size()?)
        .ok_or("No initial pane bounds")?;
    let preview = create_preview(
        main.as_ref(),
        approved.url("/initial")?,
        initial,
        Vec::new(),
    )
    .await?;
    if preview.window().label() != main.label() || main.app_handle().windows().len() != 1 {
        return Err("Preview opened outside the existing native window".into());
    }
    let mut label = preview.label().to_string();
    wait_until(|| {
        approved.saw("/initial")
            && [
                "/ipc-denied/initial",
                "/ipc-unavailable/initial",
                "/ipc-error/initial",
                "/ipc-executed/initial",
            ]
            .iter()
            .any(|path| approved.saw(path))
    })
    .await?;
    if !approved.saw("/ipc-denied/initial") || approved.saw("/ipc-executed/initial") {
        return Err("Preview did not enforce the privileged command ACL".into());
    }
    if evaluate(&preview, "document.title").await? != r#""Approved Preview Fixture""# {
        return Err("Approved preview document did not render".into());
    }
    crate::app_windows::open_main_window(main.app_handle()).map_err(|error| error.to_string())?;
    main.eval(r#"window.__TAURI_INTERNALS__.invoke('set_always_on_top', {enabled:false}).then((value) => fetch('/window-control/' + value))"#)?;
    wait_until(|| approved.saw("/window-control/false")).await?;
    verify_bounds(&preview, INITIAL_BOUNDS).await?;
    place_preview(&preview, RESIZED_BOUNDS.clamped(main.inner_size()?)).await?;
    tokio::time::sleep(Duration::from_millis(150)).await;
    verify_bounds(&preview, RESIZED_BOUNDS).await?;
    verify_snapshot(&preview).await?;
    verify_diagnostics(&preview).await?;
    eprintln!(
        "Preview rendered and resized inside the existing window. Trusted main IPC succeeded; child IPC was denied."
    );

    preview.navigate(approved.url("/local-redirect")?)?;
    wait_until(|| {
        approved.saw("/redirect-ok") && preview.url().is_ok_and(|url| url.path() == "/redirect-ok")
    })
    .await?;
    eprintln!("Same-origin redirect remained available");

    #[cfg(windows)]
    {
        let frame = serde_json::to_string(other.url("/cross-origin-frame")?.as_str())?;
        preview.eval(format!(
            "for (const url of [{frame}, '/same-origin-frame']) {{ const frame = document.createElement('iframe'); frame.src = url; document.body.append(frame); }}"
        ))?;
        wait_until(|| approved.saw("/same-origin-frame")).await?;
        tokio::time::sleep(Duration::from_millis(350)).await;
        if other.saw("/cross-origin-frame") {
            return Err("A cross-origin frame reached an unapproved origin".into());
        }
    }

    let target = serde_json::to_string(other.url("/direct")?.as_str())?;
    preview.eval(format!("window.location.assign({target})"))?;
    tokio::time::sleep(Duration::from_millis(350)).await;
    let after_direct = evaluate(&preview, "location.pathname").await?;
    if other.saw("/direct") {
        return Err("The direct request reached an unapproved origin".into());
    }
    if after_direct != r#""/redirect-ok""# {
        return Err("Preview navigated directly to an unapproved origin".into());
    }
    preview.eval("window.location.assign('/leave')")?;
    wait_until(|| approved.saw("/leave")).await?;
    tokio::time::sleep(Duration::from_millis(350)).await;
    if other.saw("/redirected") {
        return Err("The redirected request reached an unapproved origin".into());
    }
    if evaluate(&preview, "location.pathname").await? != r#""/redirect-ok""# {
        return Err("Preview left the approved document".into());
    }
    eprintln!("Direct and redirected navigation to a second loopback origin were blocked");
    eprintln!(
        "Alternate loopback server received direct={} redirected={}",
        other.saw("/direct"),
        other.saw("/redirected")
    );

    if std::env::var_os("ELLMGATE_PREVIEW_PUBLIC_SMOKE").is_some() {
        close_preview(&preview)?;
        let requested = format!(
            "http://preview-smoke.example.com:{}/public-preview",
            other.address.port()
        );
        let url = project_preview_policy::project_preview_url(&requested)
            .ok_or("Public fixture name did not pass preview address validation")?;
        let bounds = RESIZED_BOUNDS
            .clamped(main.inner_size()?)
            .ok_or("No public preview bounds")?;
        let public = create_preview(main.as_ref(), url, bounds, vec![approved.url("/")?]).await?;
        if wait_until(|| other.saw("/public-preview")).await.is_err() {
            let message = evaluate(&public, "document.title + ' ' + document.body.innerText").await;
            return Err(
                format!("Qualified fixture was not reached. Native document: {message:?}").into(),
            );
        }
        wait_until(|| {
            public
                .url()
                .is_ok_and(|url| url.path() == "/public-preview")
        })
        .await?;
        verify_diagnostics(&public).await?;
        verify_snapshot(&public).await?;
        if other.saw("/ipc-executed/public-preview") {
            return Err("Public browser fixture unexpectedly ran a privileged command".into());
        }
        label = public.label().to_string();
        eprintln!(
            "A qualified public-style hostname rendered with read-only diagnostics and viewport capture"
        );
    }

    let app = main.app_handle().clone();
    main.destroy()?;
    wait_until(|| app.get_webview(&label).is_none()).await?;
    eprintln!("Preview was removed when the main window was destroyed");
    Ok(())
}

#[test]
#[ignore = "Requires a native webview and a graphical session"]
fn native_project_preview_smoke() -> TestResult {
    let denied = Site::start(None)?;
    let approved = Site::start(Some(denied.address))?;
    #[cfg(windows)]
    let scratch = tempfile::tempdir()?;
    #[cfg(windows)]
    let main_profile = scratch.path().join("main-test-profile");
    let (send, receive) = mpsc::channel();
    let home = approved.url("/acl-main")?;
    let mut context = tauri::generate_context!();
    context.config_mut().build.dev_url = Some(approved.url("/")?);
    context.config_mut().identifier = String::from("au.com.ellmgate.preview-smoke");
    let ipc = crate::ipc_surface();
    let app = tauri::Builder::default()
        .any_thread()
        .invoke_handler(ipc.invoke_handler())
        .manage(ProjectPreview::default())
        .setup(move |app| {
            let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(home))
                .inner_size(800.0, 600.0)
                .incognito(true)
                .visible(cfg!(target_os = "linux"));
            #[cfg(windows)]
            let builder = builder.data_directory(main_profile);
            let main = builder.build()?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = check_preview(&main, &approved, &denied).await;
                let _ = send.send(result);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;

    app.run_return(|app, event| match event {
        #[cfg(windows)]
        tauri::RunEvent::ExitRequested { code, api, .. } if defer_exit(app, code) => {
            api.prevent_exit()
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == MAIN_LABEL => close_with_main(app),
        tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        _ => {}
    });
    receive.recv_timeout(LOAD_LIMIT)??;
    Ok(())
}

async fn check_chromium_host(
    main: &WebviewWindow,
    approved: &Site,
    protected: &Site,
) -> TestResult {
    let app = main.app_handle();
    let window = main.as_ref();
    let mut rendered = None;
    let owner = String::from("chromium-fixture");
    let selected = open_project_preview(
        window.clone(),
        app.state::<ProjectPreview>(),
        app.state::<EngineSession>(),
        approved.url("/initial")?.to_string(),
        owner.clone(),
        INITIAL_BOUNDS,
    )
    .await?;
    if !matches!(selected, ProjectPreviewRenderer::Chromium) {
        return Err("The desktop did not select Chromium".into());
    }
    wait_until(|| approved.saw("/ipc-unavailable/initial")).await?;
    if approved.saw("/ipc-executed/initial") || protected.saw("/initial") {
        return Err("The Chromium page reached privileged application resources".into());
    }
    tokio::time::timeout(LOAD_LIMIT, async {
        loop {
            if let Ok(image) = capture_project_preview(
                window.clone(),
                app.state::<ProjectPreview>(),
                owner.clone(),
            )
            .await
            {
                rendered = Some(image);
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .await?;
    if !rendered.is_some_and(|image| image.starts_with("data:image/png;base64,iVBORw0KGgo")) {
        return Err("The Chromium frame did not reach the Desktop capture command".into());
    }
    let details =
        inspect_project_preview(window.clone(), app.state::<ProjectPreview>(), owner.clone())
            .await?;
    if details.title != "Approved Preview Fixture"
        || details.origin != approved.url("/")?.origin().ascii_serialization()
    {
        return Err("Desktop received incorrect Chromium diagnostics".into());
    }
    let hidden = ProjectPreviewBounds {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
    };
    resize_project_preview(
        window.clone(),
        app.state::<ProjectPreview>(),
        owner.clone(),
        hidden,
    )
    .await?;
    if capture_project_preview(window.clone(), app.state::<ProjectPreview>(), owner.clone())
        .await
        .is_ok()
    {
        return Err("Desktop captured a hidden Chromium viewport".into());
    }
    close_project_preview(window.clone(), app.state::<ProjectPreview>(), owner).await?;
    let state = app.state::<ProjectPreview>();
    if state.chromium_live.load(Ordering::Acquire) || state.active.lock().await.is_some() {
        return Err("The Chromium session survived Desktop close".into());
    }
    Ok(())
}

#[test]
#[ignore = "Requires the built Chromium helper and netproxy in a graphical session"]
fn chromium_native_host_smoke() -> TestResult {
    use futures::FutureExt;

    let protected = Site::start(None)?;
    let trusted = Site::start(None)?;
    let approved = Site::start(Some(protected.address))?;
    #[cfg(windows)]
    let scratch = tempfile::tempdir()?;
    #[cfg(windows)]
    let profile = scratch.path().join("chromium-host-main");
    let (ready, signal) = tokio::sync::oneshot::channel();
    ready
        .send(Ok(crate::startup::ServerReadyData {
            url: protected.url("/")?.to_string(),
            password: None,
        }))
        .map_err(|_| "The mock engine receiver was already closed")?;
    let (send, receive) = mpsc::channel();
    let home = trusted.url("/acl-main")?;
    let mut context = tauri::generate_context!();
    context.config_mut().build.dev_url = Some(trusted.url("/")?);
    context.config_mut().identifier = String::from("au.com.ellmgate.chromium-smoke");
    let ipc = crate::ipc_surface();
    let app = tauri::Builder::default()
        .any_thread()
        .invoke_handler(ipc.invoke_handler())
        .manage(ProjectPreview::default())
        .manage(EngineSession::new(signal.shared()))
        .setup(move |app| {
            let builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(home))
                .inner_size(800.0, 600.0)
                .incognito(true)
                .visible(false);
            #[cfg(windows)]
            let builder = builder.data_directory(profile);
            let main = builder.build()?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = check_chromium_host(&main, &approved, &protected).await;
                let _ = send.send(result);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)?;

    app.run_return(|app, event| {
        if let tauri::RunEvent::ExitRequested { code, api, .. } = event
            && defer_exit(app, code)
        {
            api.prevent_exit();
        }
    });
    receive.recv_timeout(LOAD_LIMIT)??;
    Ok(())
}
