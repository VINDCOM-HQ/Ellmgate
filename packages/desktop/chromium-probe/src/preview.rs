use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use cef::*;
use std::{
    cell::{Cell, RefCell},
    io::{self, BufRead, BufReader, Read, Write},
    rc::Rc,
    sync::mpsc::{Receiver, TryRecvError, sync_channel},
    thread,
    time::Duration,
};
use url::Url;

use crate::{
    protocol::{self, Command, Input, Open, Response, Viewport},
    pump_until,
    url_policy::{NavigationPolicy, project_preview_url},
};

const DETAILS: &str = r#"(() => {
    const page = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    return {
        title: document.title.slice(0, 200),
        readyState: document.readyState,
        status: page?.responseStatus || null,
        elapsedMs: page?.loadEventEnd && Math.round(page.loadEventEnd) || null,
        resourceCount: resources.length,
        failedResources: resources.filter(resource => resource.responseStatus >= 400).length,
        text: document.body?.innerText?.slice(0, 3200) ?? ''
    };
})()"#;

pub(crate) struct Preview {
    initial: Url,
    pub(crate) proxy_port: u16,
    viewport: Viewport,
    policy: NavigationPolicy,
    reader: BufReader<io::Stdin>,
}

impl Preview {
    pub(crate) fn read() -> io::Result<Self> {
        let mut reader = BufReader::new(io::stdin());
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid Chromium startup");
        let Open {
            version,
            address,
            protected,
            proxy_port,
            viewport,
        } = read_command(&mut reader)?.ok_or_else(invalid)?;
        let initial = project_preview_url(&address).ok_or_else(invalid)?;
        if version != protocol::VERSION
            || !viewport.valid()
            || protected.len() > 16
            || proxy_port == 0
        {
            return Err(invalid());
        }
        let protected = protected
            .iter()
            .map(|address| Url::parse(address))
            .collect::<Result<Vec<_>, _>>()
            .map_err(io::Error::other)?;
        let policy = NavigationPolicy::new(initial.clone(), protected);
        if !policy.allows(&initial) {
            return Err(invalid());
        }
        Ok(Self {
            initial,
            proxy_port,
            viewport,
            policy,
            reader,
        })
    }

    pub(crate) fn run(self) -> io::Result<()> {
        let render = Rc::new(RenderState::new(self.viewport));
        let closed = Rc::new(Cell::new(false));
        let mut client = PreviewClient::new(self.policy.clone(), render.clone(), closed.clone());
        let mut context_handler = PreviewContext::new(self.policy.clone());
        let mut context = request_context_create_context(
            Some(&RequestContextSettings::default()),
            Some(&mut context_handler),
        )
        .ok_or_else(|| io::Error::other("Cannot create isolated Chromium context"))?;
        let browser = browser_host_create_browser_sync(
            Some(&WindowInfo::default().set_as_windowless(Default::default())),
            Some(&mut client),
            Some(&self.initial.as_str().into()),
            Some(&BrowserSettings {
                windowless_frame_rate: 20,
                background_color: 0xffffffff,
                ..Default::default()
            }),
            None,
            Some(&mut context),
        )
        .ok_or_else(|| io::Error::other("Cannot create Chromium preview"))?;
        let host = browser
            .host()
            .ok_or_else(|| io::Error::other("Cannot get Chromium browser host"))?;
        let commands = read_commands(self.reader);
        let mut writer = io::stdout().lock();
        let result = protocol::write_message(
            &mut writer,
            &Response::Ready {
                version: protocol::VERSION,
            },
            protocol::MAX_RESPONSE,
        )
        .and_then(|()| process(&browser, &host, &render, &closed, commands, &mut writer));
        host.close_dev_tools();
        if !closed.get() {
            host.close_browser(1);
            if pump_until(Duration::from_secs(5), || closed.get().then_some(())).is_none() {
                std::process::exit(1);
            }
        }
        result
    }
}

fn read_command<T: serde::de::DeserializeOwned>(
    reader: &mut impl BufRead,
) -> io::Result<Option<T>> {
    let mut bytes = Vec::new();
    let count = reader
        .take((protocol::MAX_COMMAND + 2) as u64)
        .read_until(b'\n', &mut bytes)?;
    if count == 0 {
        return Ok(None);
    }
    if count > protocol::MAX_COMMAND + 1 || bytes.pop() != Some(b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid Chromium message framing",
        ));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(io::Error::other)
}

fn read_commands(mut reader: impl BufRead + Send + 'static) -> Receiver<io::Result<Command>> {
    let (send, receive) = sync_channel(8);
    thread::spawn(move || {
        loop {
            match read_command(&mut reader) {
                Ok(Some(command)) => {
                    if send.send(Ok(command)).is_err() {
                        return;
                    }
                }
                Ok(None) => return,
                Err(error) => {
                    let _ = send.send(Err(error));
                    return;
                }
            }
        }
    });
    receive
}

fn process(
    browser: &Browser,
    host: &BrowserHost,
    render: &RenderState,
    closed: &Cell<bool>,
    commands: Receiver<io::Result<Command>>,
    writer: &mut impl Write,
) -> io::Result<()> {
    while !closed.get() {
        do_message_loop_work();
        match commands.try_recv() {
            Ok(Ok(Command::Close)) | Err(TryRecvError::Disconnected) => return Ok(()),
            Ok(Ok(command)) => {
                let response = on_command(browser, host, render, command);
                protocol::write_message(writer, &response, protocol::MAX_RESPONSE)?;
            }
            Ok(Err(error)) => return Err(error),
            Err(TryRecvError::Empty) => thread::sleep(Duration::from_millis(8)),
        }
    }
    Ok(())
}

fn on_command(
    browser: &Browser,
    host: &BrowserHost,
    render: &RenderState,
    command: Command,
) -> Response {
    match command {
        Command::Resize { viewport } if viewport.hidden() => {
            render.visible.set(false);
            render.frame.take();
            host.set_focus(0);
            host.was_hidden(1);
            Response::Ok
        }
        Command::Resize { viewport } if viewport.valid() => {
            if render.viewport.replace(viewport) != viewport {
                render.frame.take();
                host.was_resized();
            }
            if !render.visible.replace(true) {
                host.was_hidden(0);
                host.invalidate(PaintElementType::VIEW);
            }
            Response::Ok
        }
        Command::Input { input } if render.visible.get() && input.valid() => {
            send_input(host, render.viewport.get(), input);
            Response::Ok
        }
        Command::Frame { since } if render.visible.get() => render.get_frame(Some(since)),
        Command::Capture if render.visible.get() => render.get_frame(None),
        Command::Inspect if render.visible.get() => {
            inspect(browser, host).unwrap_or(Response::Unavailable)
        }
        Command::DevTools if render.visible.get() => {
            if show_dev_tools(host) {
                Response::Ok
            } else {
                Response::Unavailable
            }
        }
        _ => Response::Unavailable,
    }
}

fn show_dev_tools(host: &BrowserHost) -> bool {
    let window = WindowInfo::default();
    #[cfg(windows)]
    let window = window.set_as_popup(Default::default(), "Ellmgate Browser DevTools");
    host.show_dev_tools(Some(&window), None, Some(&BrowserSettings::default()), None);
    pump_until(Duration::from_secs(3), || {
        (host.has_dev_tools() == 1).then_some(())
    })
    .is_some()
}

fn send_input(host: &BrowserHost, viewport: Viewport, input: Input) {
    let mouse = |x: i32, y: i32, modifiers| MouseEvent {
        x: x.clamp(0, 10_000) * (viewport.width as i32 - 1) / 10_000,
        y: y.clamp(0, 10_000) * (viewport.height as i32 - 1) / 10_000,
        modifiers,
    };
    match input {
        Input::Move { x, y, modifiers } => {
            host.send_mouse_move_event(Some(&mouse(x, y, modifiers)), 0)
        }
        Input::Leave => host.send_mouse_move_event(Some(&mouse(0, 0, 0)), 1),
        Input::Button {
            x,
            y,
            button,
            down,
            clicks,
            modifiers,
        } => {
            let button = [
                MouseButtonType::LEFT,
                MouseButtonType::MIDDLE,
                MouseButtonType::RIGHT,
            ][button as usize];
            host.send_mouse_click_event(
                Some(&mouse(x, y, modifiers)),
                button,
                i32::from(!down),
                i32::from(clicks),
            );
        }
        Input::Wheel {
            x,
            y,
            dx,
            dy,
            modifiers,
        } => host.send_mouse_wheel_event(Some(&mouse(x, y, modifiers)), dx, dy),
        Input::Focus { focused } => host.set_focus(i32::from(focused)),
        Input::Text { text } => {
            if let Some(mut params) = dictionary_value_create()
                && params.set_string(Some(&"text".into()), Some(&text.as_str().into())) == 1
            {
                host.execute_dev_tools_method(
                    0,
                    Some(&"Input.insertText".into()),
                    Some(&mut params),
                );
            }
        }
        Input::Key {
            code,
            down,
            modifiers,
        } => host.send_key_event(Some(&KeyEvent {
            type_: if down {
                KeyEventType::RAWKEYDOWN
            } else {
                KeyEventType::KEYUP
            },
            modifiers,
            windows_key_code: i32::from(code),
            ..Default::default()
        })),
    }
}

struct FrameData {
    sequence: u64,
    raw: Vec<u8>,
    encoded: Option<String>,
}

struct RenderState {
    viewport: Cell<Viewport>,
    visible: Cell<bool>,
    sequence: Cell<u64>,
    frame: RefCell<Option<FrameData>>,
}

impl RenderState {
    fn new(viewport: Viewport) -> Self {
        Self {
            viewport: Cell::new(viewport),
            visible: Cell::new(true),
            sequence: Cell::new(0),
            frame: RefCell::new(None),
        }
    }

    fn get_frame(&self, since: Option<u64>) -> Response {
        let mut guard = self.frame.borrow_mut();
        let Some(frame) = guard.as_mut() else {
            return if since.is_some() {
                Response::Unchanged
            } else {
                Response::Unavailable
            };
        };
        if since == Some(frame.sequence) {
            return Response::Unchanged;
        }
        if frame.encoded.is_none() {
            let mut image = Vec::new();
            if render_png(&mut image, self.viewport.get(), &frame.raw).is_err() {
                return Response::Unavailable;
            }
            frame.encoded = Some(BASE64.encode(image));
        }
        Response::Frame {
            sequence: frame.sequence,
            png: frame.encoded.clone().unwrap_or_default(),
        }
    }
}

fn render_png(
    output: &mut Vec<u8>,
    viewport: Viewport,
    pixels: &[u8],
) -> Result<(), png::EncodingError> {
    let mut encoder = png::Encoder::new(output, viewport.width, viewport.height);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()
}

wrap_render_handler! {
    struct PreviewRenderer { state: Rc<RenderState> }
    impl RenderHandler {
        fn view_rect(&self, _browser: Option<&mut Browser>, rect: Option<&mut Rect>) {
            if let Some(rect) = rect {
                let size = self.state.viewport.get();
                *rect = Rect { x: 0, y: 0, width: size.width as i32, height: size.height as i32 };
            }
        }

        fn screen_info(&self, _browser: Option<&mut Browser>, info: Option<&mut ScreenInfo>) -> i32 {
            if let Some(info) = info {
                info.device_scale_factor = 1.0;
                return 1;
            }
            0
        }

        fn on_paint(&self, _browser: Option<&mut Browser>, element: PaintElementType, _dirty: Option<&[Rect]>, pixels: *const u8, width: i32, height: i32) {
            let size = self.state.viewport.get();
            if element != PaintElementType::VIEW || pixels.is_null() || !self.state.visible.get() || !size.valid()
                || width != size.width as i32 || height != size.height as i32
            {
                return;
            }
            let length = size.width as usize * size.height as usize * 4;
            let mut rgba = unsafe { std::slice::from_raw_parts(pixels, length) }.to_vec();
            for pixel in rgba.as_chunks_mut::<4>().0 {
                pixel.swap(0, 2);
            }
            let sequence = self.state.sequence.get() + 1;
            self.state.sequence.set(sequence);
            self.state.frame.replace(Some(FrameData { sequence, raw: rgba, encoded: None }));
        }
    }
}

wrap_life_span_handler! {
    struct PreviewLife { closed: Rc<Cell<bool>> }
    impl LifeSpanHandler {
        fn on_before_popup(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _popup: i32, _url: Option<&CefString>, _name: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32, _features: Option<&PopupFeatures>, _window: Option<&mut WindowInfo>, _client: Option<&mut Option<Client>>, _settings: Option<&mut BrowserSettings>, _extra: Option<&mut Option<DictionaryValue>>, _no_script: Option<&mut i32>) -> i32 {
            1
        }

        fn on_before_close(&self, _browser: Option<&mut Browser>) {
            self.closed.set(true);
        }
    }
}

wrap_display_handler! {
    struct PreviewDisplay { state: Rc<RenderState> }
    impl DisplayHandler {
        fn on_address_change(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _url: Option<&CefString>) {
            if frame.is_some_and(|value| value.is_main() == 1) {
                self.state.frame.take();
            }
        }
    }
}

wrap_request_handler! {
    struct PreviewNavigation { policy: NavigationPolicy }
    impl RequestHandler {
        fn on_before_browse(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, request: Option<&mut Request>, _gesture: i32, _redirect: i32) -> i32 {
            i32::from(!request_url(request).is_some_and(|url| self.policy.allows(&url)))
        }

        fn on_open_urlfrom_tab(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _url: Option<&CefString>, _disposition: WindowOpenDisposition, _gesture: i32) -> i32 {
            1
        }
    }
}

fn allows_resource(policy: &NavigationPolicy, mut candidate: Url) -> bool {
    let scheme = match candidate.scheme() {
        "ws" => "http",
        "wss" => "https",
        _ => return policy.allows(&candidate),
    };
    candidate.set_scheme(scheme).is_ok() && policy.allows(&candidate)
}

fn request_url(request: Option<&mut Request>) -> Option<Url> {
    Url::parse(&CefString::from(&request?.url()).to_string()).ok()
}

wrap_request_context_handler! {
    struct PreviewContext { policy: NavigationPolicy }
    impl RequestContextHandler {
        fn resource_request_handler(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, _navigation: i32, download: i32, _initiator: Option<&CefString>, _disable_default: Option<&mut i32>) -> Option<ResourceRequestHandler> {
            Some(PreviewResources::new(self.policy.clone(), download != 0))
        }
    }
}

wrap_resource_request_handler! {
    struct PreviewResources { policy: NavigationPolicy, download: bool }
    impl ResourceRequestHandler {
        fn on_before_resource_load(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, request: Option<&mut Request>, _callback: Option<&mut Callback>) -> ReturnValue {
            if !self.download && request_url(request).is_some_and(|url| allows_resource(&self.policy, url)) {
                ReturnValue::CONTINUE
            } else {
                ReturnValue::CANCEL
            }
        }

        fn on_protocol_execution(&self, _browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _request: Option<&mut Request>, allow: Option<&mut i32>) {
            if let Some(allow) = allow { *allow = 0; }
        }
    }
}

wrap_download_handler! {
    struct NoDownloads;
    impl DownloadHandler {
        fn can_download(&self, _browser: Option<&mut Browser>, _url: Option<&CefString>, _method: Option<&CefString>) -> i32 {
            0
        }
    }
}

wrap_client! {
    struct PreviewClient { policy: NavigationPolicy, render: Rc<RenderState>, closed: Rc<Cell<bool>> }
    impl Client {
        fn request_handler(&self) -> Option<RequestHandler> { Some(PreviewNavigation::new(self.policy.clone())) }
        fn render_handler(&self) -> Option<RenderHandler> { Some(PreviewRenderer::new(self.render.clone())) }
        fn display_handler(&self) -> Option<DisplayHandler> { Some(PreviewDisplay::new(self.render.clone())) }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> { Some(PreviewLife::new(self.closed.clone())) }
        fn download_handler(&self) -> Option<DownloadHandler> { Some(NoDownloads::new()) }
    }
}

wrap_dev_tools_message_observer! {
    struct PreviewInspector { result: Rc<RefCell<Option<serde_json::Value>>>, requested: Rc<Cell<i32>> }
    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(&self, _browser: Option<&mut Browser>, id: i32, success: i32, message: Option<&[u8]>) {
            if id == self.requested.get() && success == 1 {
                let result = message.filter(|bytes| bytes.len() <= 64 * 1024)
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
                    .and_then(|value| value["result"]["value"].as_object().cloned());
                self.result.replace(result.map(serde_json::Value::Object));
            }
        }
    }
}

fn inspect(browser: &Browser, host: &BrowserHost) -> Option<Response> {
    let address = || {
        let frame = browser.main_frame()?;
        let url = Url::parse(&CefString::from(&frame.url()).to_string()).ok()?;
        matches!(url.scheme(), "http" | "https").then_some(url)
    };
    let initial = address()?;
    let result = Rc::new(RefCell::new(None));
    let requested = Rc::new(Cell::new(0));
    let _registration = host.add_dev_tools_message_observer(Some(&mut PreviewInspector::new(
        result.clone(),
        requested.clone(),
    )))?;
    let mut params = dictionary_value_create()?;
    if params.set_string(Some(&"expression".into()), Some(&DETAILS.into())) != 1
        || params.set_bool(Some(&"returnByValue".into()), 1) != 1
    {
        return None;
    }
    let id = host.execute_dev_tools_method(0, Some(&"Runtime.evaluate".into()), Some(&mut params));
    if id <= 0 {
        return None;
    }
    requested.set(id);
    let mut details = pump_until(Duration::from_secs(3), || result.take())?;
    if address()? != initial {
        return None;
    }
    details["origin"] = initial.origin().ascii_serialization().into();
    Some(Response::Details { details })
}
