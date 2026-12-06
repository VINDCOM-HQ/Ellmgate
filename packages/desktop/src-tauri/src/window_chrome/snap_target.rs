use std::cell::Cell;
use std::ffi::c_void;
use std::rc::Rc;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use tauri::{AppHandle, Manager, Runtime};
use tauri_specta::Event;
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CREATESTRUCTW, CreateWindowExW, DefWindowProcW, GA_ROOT, GCW_ATOM, GetAncestor,
    GetClassLongPtrW, GetParent, GetWindowLongPtrW, HTMAXBUTTON, HWND_TOP, IDC_ARROW, IsWindow,
    IsZoomed, LoadCursorW, PostMessageW, RegisterClassW, SC_MAXIMIZE, SC_RESTORE,
    SET_WINDOW_POS_FLAGS, SW_HIDE, SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, SetWindowLongPtrW,
    SetWindowPos, ShowWindow, WINDOW_EX_STYLE, WINDOW_LONG_PTR_INDEX, WM_NCCREATE, WM_NCDESTROY,
    WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_SYSCOMMAND,
    WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS, WS_VISIBLE,
};
use windows::core::{PCWSTR, w};

use super::{SnapTargetBounds, SnapTargetChanged, SnapTargetPointer};
use crate::app_windows::MAIN_LABEL;
use crate::ipc_error::{IpcError, IpcErrorCode};

const CLASS_NAME: PCWSTR = w!("EllmgateSnapTarget");
const STATE_SLOT: WINDOW_LONG_PTR_INDEX = WINDOW_LONG_PTR_INDEX(0);
const MAIN_THREAD_WAIT: Duration = Duration::from_secs(2);

static CLASS_ATOM: OnceLock<u16> = OnceLock::new();
static REGISTRATION: Mutex<()> = Mutex::new(());

type Notify = Box<dyn Fn(SnapTargetPointer)>;

#[derive(Default)]
pub(crate) struct SnapTargetSlot(AtomicIsize);

struct PointerState {
    notify: Notify,
    tracking: Cell<bool>,
    pressed: Cell<bool>,
}

#[derive(Clone, Copy)]
struct OurWindow(HWND);

thread_local! {
    static PENDING: Cell<*const PointerState> = const { Cell::new(std::ptr::null()) };
}

pub(super) fn place(app: &AppHandle, bounds: Option<SnapTargetBounds>) -> Result<(), IpcError> {
    let (reply, answer) = mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = reply.send(apply(&handle, bounds));
    })
    .map_err(IpcError::because(IpcErrorCode::WindowUnavailable))?;
    answer
        .recv_timeout(MAIN_THREAD_WAIT)
        .unwrap_or(Err(IpcError::new(IpcErrorCode::WindowUnavailable)))
}

pub(crate) fn hide<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(target) = current_target(&handle) {
            hide_window(target);
        }
    });
}

fn apply(app: &AppHandle, bounds: Option<SnapTargetBounds>) -> Result<(), IpcError> {
    let unavailable = || IpcError::new(IpcErrorCode::WindowUnavailable);
    let parent = main_window_handle(app).ok_or_else(unavailable)?;
    let slot = app.try_state::<SnapTargetSlot>().ok_or_else(unavailable)?;
    let (target, created) = match live_target(parent, slot.0.load(Ordering::Relaxed)) {
        Some(existing) => (existing, false),
        None => {
            let emitter = app.clone();
            let notify: Notify = Box::new(move |pointer| {
                let _ = SnapTargetChanged { pointer }.emit(&emitter);
            });
            let fresh = create(parent, notify)
                .map_err(IpcError::because(IpcErrorCode::WindowUnavailable))?;
            slot.0.store(fresh.0 as isize, Ordering::Relaxed);
            (fresh, true)
        }
    };
    position(target, bounds, created)
}

fn current_target<R: Runtime>(app: &AppHandle<R>) -> Option<HWND> {
    let parent = main_window_handle(app)?;
    let slot = app.try_state::<SnapTargetSlot>()?;
    live_target(parent, slot.0.load(Ordering::Relaxed))
}

fn main_window_handle<R: Runtime>(app: &AppHandle<R>) -> Option<HWND> {
    let window = app.get_webview_window(MAIN_LABEL)?;
    let handle = window.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Some(HWND(win32.hwnd.get() as *mut c_void)),
        _ => None,
    }
}

fn live_target(parent: HWND, raw: isize) -> Option<HWND> {
    if raw == 0 {
        return None;
    }
    let hwnd = HWND(raw as *mut c_void);
    let atom = usize::from(CLASS_ATOM.get().copied()?);
    let ours = unsafe {
        IsWindow(Some(hwnd)).as_bool()
            && GetParent(hwnd).is_ok_and(|owner| owner == parent)
            && GetClassLongPtrW(hwnd, GCW_ATOM) == atom
    };
    ours.then_some(hwnd)
}

fn hide_window(target: HWND) {
    let _ = unsafe { ShowWindow(target, SW_HIDE) };
}

fn position(target: HWND, bounds: Option<SnapTargetBounds>, raise: bool) -> Result<(), IpcError> {
    let Some(area) = bounds else {
        hide_window(target);
        return Ok(());
    };
    let order = if raise {
        SET_WINDOW_POS_FLAGS(0)
    } else {
        SWP_NOZORDER
    };
    let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW | order;
    let (x, y, width, height) = (area.x, area.y, area.width, area.height);
    let placed = unsafe { SetWindowPos(target, Some(HWND_TOP), x, y, width, height, flags) };
    placed.map_err(IpcError::because(IpcErrorCode::WindowUnavailable))
}

fn module_instance() -> windows::core::Result<HINSTANCE> {
    let module = unsafe { GetModuleHandleW(None) }?;
    Ok(HINSTANCE(module.0))
}

fn register_class(instance: HINSTANCE) -> windows::core::Result<u16> {
    if let Some(atom) = CLASS_ATOM.get() {
        return Ok(*atom);
    }
    let _registering = REGISTRATION
        .lock()
        .map_err(|_| windows::core::Error::from_win32())?;
    if let Some(atom) = CLASS_ATOM.get() {
        return Ok(*atom);
    }
    let atom = unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: instance,
            lpszClassName: CLASS_NAME,
            cbWndExtra: std::mem::size_of::<isize>() as i32,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        };
        RegisterClassW(&class)
    };
    if atom == 0 {
        return Err(windows::core::Error::from_win32());
    }
    Ok(*CLASS_ATOM.get_or_init(|| atom))
}

pub(crate) fn create(parent: HWND, notify: Notify) -> windows::core::Result<HWND> {
    let instance = module_instance()?;
    register_class(instance)?;
    let state = Rc::into_raw(Rc::new(PointerState {
        notify,
        tracking: Cell::new(false),
        pressed: Cell::new(false),
    }));
    let previous = PENDING.with(|pending| pending.replace(state));
    let created = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS_NAME,
            w!(""),
            WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
            0,
            0,
            0,
            0,
            Some(parent),
            None,
            Some(instance),
            Some(state.cast::<c_void>()),
        )
    };
    let unclaimed = PENDING.with(|pending| pending.replace(previous)) == state;
    if created.is_err() && unclaimed {
        drop(unsafe { Rc::from_raw(state) });
    }
    created
}

fn adopt(window: OurWindow, lparam: LPARAM) {
    let expected = PENDING.with(Cell::get);
    if expected.is_null() {
        return;
    }
    let creation = lparam.0 as *const CREATESTRUCTW;
    let claimed = unsafe {
        creation.as_ref().is_some_and(|created| {
            created.lpCreateParams.cast_const().cast::<PointerState>() == expected
                && GetWindowLongPtrW(window.0, STATE_SLOT) == 0
        }) && {
            SetWindowLongPtrW(window.0, STATE_SLOT, expected as isize);
            true
        }
    };
    if claimed {
        PENDING.with(|pending| pending.set(std::ptr::null()));
    }
}

fn shared_state(window: OurWindow) -> Option<Rc<PointerState>> {
    unsafe {
        let raw = GetWindowLongPtrW(window.0, STATE_SLOT) as *const PointerState;
        if raw.is_null() {
            return None;
        }
        Rc::increment_strong_count(raw);
        Some(Rc::from_raw(raw))
    }
}

fn release(window: OurWindow) {
    unsafe {
        let raw = SetWindowLongPtrW(window.0, STATE_SLOT, 0) as *const PointerState;
        if !raw.is_null() {
            drop(Rc::from_raw(raw));
        }
    }
}

fn track_leave(hwnd: HWND) -> bool {
    let mut request = TRACKMOUSEEVENT {
        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
        dwFlags: TME_LEAVE | TME_NONCLIENT,
        hwndTrack: hwnd,
        dwHoverTime: 0,
    };
    unsafe { TrackMouseEvent(&mut request) }.is_ok()
}

fn toggle_maximize(hwnd: HWND) {
    unsafe {
        let root = GetAncestor(hwnd, GA_ROOT);
        if root.is_invalid() {
            return;
        }
        let command = if IsZoomed(root).as_bool() {
            SC_RESTORE
        } else {
            SC_MAXIMIZE
        };
        let _ = PostMessageW(
            Some(root),
            WM_SYSCOMMAND,
            WPARAM(command as usize),
            LPARAM(0),
        );
    }
}

fn on_pointer(state: &PointerState, hwnd: HWND, message: u32) {
    match message {
        WM_NCMOUSEMOVE if !state.tracking.get() && track_leave(hwnd) => {
            state.tracking.set(true);
            (state.notify)(SnapTargetPointer::Enter);
        }
        WM_NCMOUSELEAVE => {
            state.tracking.set(false);
            state.pressed.set(false);
            (state.notify)(SnapTargetPointer::Leave);
        }
        WM_NCLBUTTONDOWN => {
            state.pressed.set(true);
            (state.notify)(SnapTargetPointer::Press);
        }
        WM_NCLBUTTONUP if state.pressed.replace(false) => {
            (state.notify)(SnapTargetPointer::Release);
            toggle_maximize(hwnd);
        }
        _ => {}
    }
}

fn handle_pointer(window: OurWindow, message: u32) {
    if let Some(state) = shared_state(window) {
        on_pointer(&state, window.0, message);
    }
}

fn default_procedure(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

extern "system" fn procedure(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let window = OurWindow(hwnd);
    match message {
        WM_NCHITTEST => LRESULT(HTMAXBUTTON as isize),
        WM_NCCREATE => {
            adopt(window, lparam);
            default_procedure(hwnd, message, wparam, lparam)
        }
        WM_NCMOUSEMOVE => {
            handle_pointer(window, message);
            default_procedure(hwnd, message, wparam, lparam)
        }
        WM_NCMOUSELEAVE | WM_NCLBUTTONDOWN | WM_NCLBUTTONUP => {
            handle_pointer(window, message);
            LRESULT(0)
        }
        WM_NCDESTROY => {
            release(window);
            default_procedure(hwnd, message, wparam, lparam)
        }
        _ => default_procedure(hwnd, message, wparam, lparam),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, SendMessageW, WS_OVERLAPPED};

    use super::*;

    fn hidden_parent() -> HWND {
        let created = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!(""),
                WS_OVERLAPPED,
                0,
                0,
                200,
                100,
                None,
                None,
                None,
                None,
            )
        };
        assert!(
            created.is_ok(),
            "the test parent window could not be created"
        );
        created.unwrap_or_default()
    }

    fn send(hwnd: HWND, message: u32) -> LRESULT {
        unsafe {
            SendMessageW(
                hwnd,
                message,
                Some(WPARAM(HTMAXBUTTON as usize)),
                Some(LPARAM(0)),
            )
        }
    }

    fn recording() -> (Rc<RefCell<Vec<SnapTargetPointer>>>, Notify) {
        let seen = Rc::new(RefCell::new(Vec::new()));
        let sink = Rc::clone(&seen);
        (
            seen,
            Box::new(move |pointer| sink.borrow_mut().push(pointer)),
        )
    }

    fn target_of(parent: HWND, notify: Notify) -> HWND {
        let created = create(parent, notify);
        assert!(created.is_ok(), "the snap target could not be created");
        created.unwrap_or_default()
    }

    #[test]
    fn windows_sees_the_target_as_the_maximize_button() {
        let parent = hidden_parent();
        let (_, notify) = recording();
        let target = target_of(parent, notify);
        assert_eq!(send(target, WM_NCHITTEST), LRESULT(HTMAXBUTTON as isize));
        let _ = unsafe { DestroyWindow(parent) };
    }

    #[test]
    fn pointer_changes_are_reported_and_a_cancelled_press_does_not_maximize() {
        let parent = hidden_parent();
        let (seen, notify) = recording();
        let target = target_of(parent, notify);
        send(target, WM_NCLBUTTONDOWN);
        send(target, WM_NCMOUSELEAVE);
        send(target, WM_NCLBUTTONUP);
        assert_eq!(
            *seen.borrow(),
            vec![SnapTargetPointer::Press, SnapTargetPointer::Leave]
        );
        assert!(!unsafe { IsZoomed(parent) }.as_bool());
        let _ = unsafe { DestroyWindow(parent) };
    }

    #[test]
    fn only_a_live_target_of_this_parent_and_class_is_reused() {
        let parent = hidden_parent();
        let other = hidden_parent();
        let (_, notify) = recording();
        let target = target_of(parent, notify);
        let raw = target.0 as isize;
        assert_eq!(live_target(parent, raw), Some(target));
        assert_eq!(live_target(other, raw), None);
        assert_eq!(live_target(parent, other.0 as isize), None);
        assert_eq!(live_target(parent, 0), None);
        let _ = unsafe { DestroyWindow(parent) };
        assert_eq!(live_target(parent, raw), None);
        let _ = unsafe { DestroyWindow(other) };
    }

    #[test]
    fn a_forged_creation_message_cannot_replace_the_state() {
        let parent = hidden_parent();
        let (_, notify) = recording();
        let target = target_of(parent, notify);
        let before = unsafe { GetWindowLongPtrW(target, STATE_SLOT) };
        let forged = CREATESTRUCTW {
            lpCreateParams: 0x1000 as *mut c_void,
            ..Default::default()
        };
        unsafe {
            SendMessageW(
                target,
                WM_NCCREATE,
                Some(WPARAM(0)),
                Some(LPARAM(&forged as *const CREATESTRUCTW as isize)),
            )
        };
        assert_eq!(unsafe { GetWindowLongPtrW(target, STATE_SLOT) }, before);
        let _ = unsafe { DestroyWindow(parent) };
    }

    #[test]
    fn destroying_the_window_releases_its_state_once() {
        let parent = hidden_parent();
        let (seen, notify) = recording();
        let target = target_of(parent, notify);
        assert!(shared_state(OurWindow(target)).is_some());
        let _ = unsafe { DestroyWindow(parent) };
        assert!(!unsafe { IsWindow(Some(target)) }.as_bool());
        assert_eq!(Rc::strong_count(&seen), 1);
    }
}
