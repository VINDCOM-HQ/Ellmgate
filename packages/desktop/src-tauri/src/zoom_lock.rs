use tauri::{Runtime, Webview, plugin::Plugin, webview::PlatformWebview};

#[derive(Default)]
pub struct TrackpadZoomLock;

#[cfg(target_os = "linux")]
fn lock_native_zoom(native: PlatformWebview) {
    use gtk::glib::ObjectExt;
    const GESTURE_KEY: &str = "wk-view-zoom-gesture";
    let view = native.inner();
    unsafe {
        if let Some(gesture) = view.data::<gtk::GestureZoom>(GESTURE_KEY) {
            webkit2gtk::glib::gobject_ffi::g_signal_handlers_destroy(gesture.as_ptr().cast());
        }
    }
}

#[cfg(target_os = "macos")]
fn lock_native_zoom(native: PlatformWebview) {
    unsafe {
        let view: Option<objc2::rc::Retained<objc2_web_kit::WKWebView>> =
            objc2::rc::Retained::retain(native.inner().cast());
        if let Some(view) = view {
            view.setAllowsMagnification(false);
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn lock_native_zoom(_native: PlatformWebview) {}

impl<R: Runtime> Plugin<R> for TrackpadZoomLock {
    fn name(&self) -> &'static str {
        "ellmgate-zoom-lock"
    }

    fn webview_created(&mut self, webview: Webview<R>) {
        if let Err(failure) = webview.with_webview(lock_native_zoom) {
            tracing::debug!("[window] could not lock trackpad zoom: {failure}");
        }
    }
}
