use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use cef::{args::Args, *};
use std::{
    cell::{Cell, RefCell},
    fs::File,
    io::BufWriter,
    path::Path,
    rc::Rc,
    thread,
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
mod macos_application;
mod preview;
mod protocol;
#[path = "../../src-tauri/src/project_preview_policy.rs"]
mod url_policy;
const WIDTH: i32 = 640;
const HEIGHT: i32 = 380;
const FIXTURE_HTML: &str = r#"<meta charset="utf-8">
<title>Ellmgate Chromium</title>
<body style="background:rgb(34,102,153);color:white;font:24px sans-serif">
<button style="position:absolute;top:16px;left:16px;width:120px;height:36px"
        onclick="document.title='Ellmgate Chromium clicked'">Test click</button>
<h1 style="margin-top:80px">Ellmgate Chromium</h1>
<p>Browser viewport probe</p>
</body>"#;
const FIXTURE_BGRA: [u8; 4] = [153, 102, 34, 255];

wrap_browser_process_handler! {
    struct ProbeProcess { ready: Rc<Cell<bool>> }
    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            self.ready.set(true);
        }
    }
}

wrap_app! {
    struct ProbeApp { ready: Rc<Cell<bool>>, preview: Option<u16> }
    impl App {
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(ProbeProcess::new(self.ready.clone()))
        }

        fn on_before_command_line_processing(
            &self,
            _process_type: Option<&CefString>,
            command_line: Option<&mut CommandLine>,
        ) {
            if let Some(command_line) = command_line {
                command_line.append_switch(Some(&"disable-extensions".into()));
                command_line.append_switch(Some(&"disable-background-networking".into()));
                command_line.append_switch(Some(&"disable-component-update".into()));
                command_line.append_switch(Some(&"disable-quic".into()));
                command_line.append_switch_with_value(
                    Some(&"force-webrtc-ip-handling-policy".into()),
                    Some(&"disable_non_proxied_udp".into()),
                );
                if let Some(port) = self.preview {
                    command_line.append_switch_with_value(Some(&"proxy-server".into()), Some(&format!("http://127.0.0.1:{port}").as_str().into()));
                    command_line.append_switch_with_value(Some(&"proxy-bypass-list".into()), Some(&"<-loopback>".into()));
                    command_line.append_switch_with_value(Some(&"host-resolver-rules".into()), Some(&"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1".into()));
                }
            }
        }
    }
}

wrap_render_handler! {
    struct ProbeRender { frame: Rc<RefCell<Option<Vec<u8>>>> }
    impl RenderHandler {
        fn view_rect(&self, _browser: Option<&mut Browser>, bounds: Option<&mut Rect>) {
            if let Some(bounds) = bounds {
                *bounds = Rect { x: 0, y: 0, width: WIDTH, height: HEIGHT };
            }
        }

        fn on_paint(
            &self,
            _browser: Option<&mut Browser>,
            element: PaintElementType,
            _damage: Option<&[Rect]>,
            pixels: *const u8,
            width: i32,
            height: i32,
        ) {
            if element != PaintElementType::VIEW || pixels.is_null() || width != WIDTH || height != HEIGHT {
                return;
            }
            let pixels = unsafe { std::slice::from_raw_parts(pixels, (WIDTH * HEIGHT * 4) as usize) };
            if pixels[pixels.len() - 4..] != FIXTURE_BGRA {
                return;
            }
            let mut rgba = pixels.to_vec();
            for pixel in rgba.as_chunks_mut::<4>().0 {
                pixel.swap(0, 2);
            }
            self.frame.replace(Some(rgba));
        }
    }
}

wrap_life_span_handler! {
    struct ProbeLifeSpan { closed: Rc<Cell<bool>> }
    impl LifeSpanHandler {
        fn on_before_close(&self, _browser: Option<&mut Browser>) {
            self.closed.set(true);
        }
    }
}

wrap_client! {
    struct ProbeClient {
        frame: Rc<RefCell<Option<Vec<u8>>>>,
        closed: Rc<Cell<bool>>,
    }
    impl Client {
        fn render_handler(&self) -> Option<RenderHandler> {
            Some(ProbeRender::new(self.frame.clone()))
        }

        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(ProbeLifeSpan::new(self.closed.clone()))
        }
    }
}

wrap_dev_tools_message_observer! {
    struct ProbeDevTools { title: Rc<RefCell<Option<String>>> }
    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(
            &self,
            _browser: Option<&mut Browser>,
            message_id: i32,
            success: i32,
            response: Option<&[u8]>,
        ) {
            if message_id != 1 || success != 1 {
                return;
            }
            let title = response
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
                .and_then(|response| response["result"]["value"].as_str().map(str::to_owned));
            self.title.replace(title);
        }
    }
}

fn pump_until<T>(timeout: Duration, result: impl Fn() -> Option<T>) -> Option<T> {
    let deadline = Instant::now() + timeout;
    loop {
        do_message_loop_work();
        if let Some(result) = result() {
            return Some(result);
        }
        if Instant::now() >= deadline {
            return None;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn capture_fixture() -> Result<Vec<u8>, &'static str> {
    let frame = Rc::new(RefCell::new(None));
    let closed = Rc::new(Cell::new(false));
    let mut client = ProbeClient::new(frame.clone(), closed.clone());
    let mut context =
        request_context_create_context(Some(&RequestContextSettings::default()), None)
            .ok_or("Cannot create an in-memory browser context")?;
    let fixture = format!("data:text/html;base64,{}", BASE64.encode(FIXTURE_HTML));
    let browser = browser_host_create_browser_sync(
        Some(&WindowInfo::default().set_as_windowless(Default::default())),
        Some(&mut client),
        Some(&fixture.as_str().into()),
        Some(&BrowserSettings {
            windowless_frame_rate: 30,
            ..Default::default()
        }),
        None,
        Some(&mut context),
    )
    .ok_or("Cannot create an offscreen Chromium browser")?;
    let host = browser
        .host()
        .ok_or("Cannot get the Chromium browser host")?;
    let image = pump_until(Duration::from_secs(15), || frame.take())
        .ok_or("Chromium did not paint the fixture viewport")
        .and_then(|image| {
            let event = MouseEvent {
                x: 40,
                y: 32,
                modifiers: 0,
            };
            host.set_focus(1);
            host.send_mouse_click_event(Some(&event), MouseButtonType::LEFT, 0, 1);
            host.send_mouse_click_event(Some(&event), MouseButtonType::LEFT, 1, 1);
            inspect_fixture(&host).map(|()| image)
        });
    host.close_browser(1);
    if pump_until(Duration::from_secs(5), || closed.get().then_some(())).is_none() {
        eprintln!("Chromium did not close its browser.");
        std::process::exit(1);
    }
    image
}

fn inspect_fixture(host: &BrowserHost) -> Result<(), &'static str> {
    let title = Rc::new(RefCell::new(None));
    let mut observer = ProbeDevTools::new(title.clone());
    let _registration = host
        .add_dev_tools_message_observer(Some(&mut observer))
        .ok_or("Cannot attach the Chromium developer tools observer")?;
    let mut params =
        dictionary_value_create().ok_or("Cannot create Chromium developer tools parameters")?;
    let expression = "new Promise(resolve => setTimeout(() => resolve(document.title), 120))";
    if params.set_string(Some(&"expression".into()), Some(&expression.into())) != 1
        || params.set_bool(Some(&"awaitPromise".into()), 1) != 1
    {
        return Err("Cannot set Chromium developer tools parameters");
    }
    if host.execute_dev_tools_method(1, Some(&"Runtime.evaluate".into()), Some(&mut params)) != 1 {
        return Err("Cannot read the fixture title through Chromium DevTools");
    }
    let title = pump_until(Duration::from_secs(5), || title.take());
    if title.as_deref() != Some("Ellmgate Chromium clicked") {
        return Err("Chromium did not acknowledge the fixture click through DevTools");
    }
    Ok(())
}

fn write_png(path: &Path, pixels: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    let mut encoder = png::Encoder::new(
        BufWriter::new(File::create(path)?),
        WIDTH as u32,
        HEIGHT as u32,
    );
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(())
}

fn browser_main(sandbox: *mut u8) -> Result<i32, Box<dyn std::error::Error>> {
    let args = Args::new();
    let is_helper = std::env::args_os()
        .skip(1)
        .any(|arg| arg.to_str().is_some_and(|arg| arg.starts_with("--type=")));
    #[cfg(target_os = "macos")]
    let _sandbox = is_helper.then(|| {
        let mut sandbox = sandbox::Sandbox::new();
        sandbox.initialize(args.as_main_args());
        sandbox
    });
    #[cfg(target_os = "macos")]
    let _library = {
        let loader = library_loader::LibraryLoader::new(&std::env::current_exe()?, is_helper);
        if !loader.load() {
            return Err("Cannot load the bundled Chromium framework".into());
        }
        loader
    };
    if cfg!(windows) && sandbox.is_null() {
        return Err("The Chromium bootstrap did not supply a sandbox".into());
    }
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
    let ready = Rc::new(Cell::new(false));
    let preview = if !is_helper && std::env::var_os("ELLMGATE_CHROMIUM_PREVIEW").is_some() {
        Some(preview::Preview::read()?)
    } else {
        None
    };
    let mut app = ProbeApp::new(
        ready.clone(),
        preview.as_ref().map(|state| state.proxy_port),
    );
    let result = execute_process(Some(args.as_main_args()), Some(&mut app), sandbox);
    if is_helper {
        return Ok(result);
    }
    if result >= 0 {
        return Err("Chromium unexpectedly handled the host as a subprocess".into());
    }
    #[cfg(target_os = "macos")]
    macos_application::initialize()?;
    let directory = std::env::var("ELLMGATE_CHROMIUM_PROBE_DIR")?;
    let directory = Path::new(&directory);
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("Chromium requires an existing absolute probe directory".into());
    }
    let profile_directory = std::env::var("ELLMGATE_CHROMIUM_PROFILE_DIR")?;
    let profile_directory = Path::new(&profile_directory);
    if !profile_directory.is_dir() || profile_directory.parent() != Some(directory) {
        return Err("Chromium requires a profile directory inside the probe directory".into());
    }
    let profile = tempfile::Builder::new()
        .prefix("chromium-probe-")
        .tempdir_in(profile_directory)?;
    let settings = Settings {
        root_cache_path: profile
            .path()
            .to_str()
            .ok_or("Invalid Chromium profile path")?
            .into(),
        windowless_rendering_enabled: 1,
        command_line_args_disabled: 1,
        ..Default::default()
    };
    if initialize(
        Some(args.as_main_args()),
        Some(&settings),
        Some(&mut app),
        sandbox,
    ) != 1
    {
        return Err("Cannot initialize sandboxed Chromium".into());
    }
    if pump_until(Duration::from_secs(10), || ready.get().then_some(())).is_none() {
        shutdown();
        return Err("Chromium did not initialize its browser context".into());
    }
    let result = if let Some(preview) = preview {
        preview.run().map_err(Into::into)
    } else {
        capture_fixture()
            .map_err(Into::into)
            .and_then(|image| write_png(&directory.join("chromium-viewport.png"), &image))
    };
    shutdown();
    result?;
    Ok(0)
}

pub fn run(sandbox: *mut u8) -> i32 {
    match browser_main(sandbox) {
        Ok(code) if code >= 0 => code,
        Ok(_) => 1,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

#[cfg(windows)]
#[unsafe(no_mangle)]
pub extern "C" fn RunConsoleMain(
    _argc: i32,
    _argv: *mut *mut std::ffi::c_char,
    sandbox: *mut u8,
    _version: *mut u8,
) -> i32 {
    run(sandbox)
}
