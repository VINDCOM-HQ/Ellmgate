use tauri::Webview;
use tokio::sync::oneshot;

pub(crate) const MAX_PNG_BYTES: usize = 8 * 1024 * 1024;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const PNG_HEADER: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

type SnapshotReply = oneshot::Sender<Option<Vec<u8>>>;

fn fits_viewport(width: u32, height: u32) -> bool {
    width != 0 && height != 0 && u64::from(width) * u64::from(height) <= MAX_PIXELS
}

fn checked_png(bytes: Vec<u8>) -> Option<Vec<u8>> {
    if bytes.len() > MAX_PNG_BYTES || bytes.get(..8)? != PNG_HEADER || bytes.get(12..16)? != b"IHDR"
    {
        return None;
    }
    let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
    let height = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?);
    fits_viewport(width, height).then_some(bytes)
}

pub(crate) fn begin_snapshot(preview: &Webview, reply: SnapshotReply) -> Result<(), tauri::Error> {
    if !preview
        .label()
        .starts_with(crate::project_preview::LABEL_PREFIX)
        || preview.window().is_minimized()?
        || !preview
            .size()
            .is_ok_and(|size| fits_viewport(size.width, size.height))
    {
        let _ = reply.send(None);
        return Ok(());
    }

    preview.with_webview(move |native| platform::capture(native, reply))
}

#[cfg(target_os = "linux")]
mod platform {
    use std::io::{self, Write};

    use gtk::{gio, prelude::WidgetExt};
    use tauri::webview::PlatformWebview;
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

    use super::{MAX_PNG_BYTES, SnapshotReply, checked_png};

    #[derive(Default)]
    struct PngBuffer(Vec<u8>);

    impl Write for PngBuffer {
        fn write(&mut self, chunk: &[u8]) -> io::Result<usize> {
            if chunk.len() > MAX_PNG_BYTES - self.0.len() {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            self.0.extend_from_slice(chunk);
            Ok(chunk.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    pub(super) fn capture(native: PlatformWebview, reply: SnapshotReply) {
        let view = native.inner();
        if !view.is_mapped() {
            let _ = reply.send(None);
            return;
        }
        view.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::empty(),
            None::<&gio::Cancellable>,
            move |result| {
                let bytes = result.ok().and_then(|surface| {
                    let mut output = PngBuffer::default();
                    surface.write_to_png(&mut output).ok()?;
                    checked_png(output.0)
                });
                let _ = reply.send(bytes);
            },
        );
    }
}

#[cfg(windows)]
mod platform {
    use std::{cell::RefCell, rc::Rc};

    use tauri::webview::PlatformWebview;
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows_062::Win32::{
        Foundation::HGLOBAL,
        System::Com::{
            IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
            StructuredStorage::CreateStreamOnHGlobal,
        },
    };
    use windows_core::BOOL;

    use super::{MAX_PNG_BYTES, SnapshotReply, checked_png};

    fn read_stream(stream: &IStream) -> Option<Vec<u8>> {
        let mut stats = STATSTG::default();
        unsafe { stream.Stat(&mut stats, STATFLAG_NONAME) }.ok()?;
        let size = usize::try_from(stats.cbSize).ok()?;
        if size == 0 || size > MAX_PNG_BYTES {
            return None;
        }
        let mut bytes = vec![0; size];
        let mut read = 0;
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
            stream
                .Read(bytes.as_mut_ptr().cast(), size as u32, Some(&mut read))
                .ok()
                .ok()?;
        }
        (usize::try_from(read).ok()? == size).then(|| checked_png(bytes))?
    }

    fn start_capture(
        native: PlatformWebview,
        reply: Rc<RefCell<Option<SnapshotReply>>>,
    ) -> Option<()> {
        let controller = native.controller();
        let mut visible = BOOL::default();
        unsafe { controller.IsVisible(&mut visible) }.ok()?;
        if !visible.as_bool() {
            return None;
        }

        let view = unsafe { controller.CoreWebView2() }.ok()?;
        let stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }.ok()?;
        let image = stream.clone();
        let done = CapturePreviewCompletedHandler::create(Box::new(move |result| {
            if let Some(reply) = reply.take() {
                let bytes = result.ok().and_then(|()| read_stream(&image));
                let _ = reply.send(bytes);
            }
            Ok(())
        }));
        unsafe {
            view.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &done,
            )
        }
        .ok()
    }

    pub(super) fn capture(native: PlatformWebview, reply: SnapshotReply) {
        let reply = Rc::new(RefCell::new(Some(reply)));
        if start_capture(native, Rc::clone(&reply)).is_none()
            && let Some(reply) = reply.take()
        {
            let _ = reply.send(None);
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::cell::RefCell;

    use block2::RcBlock;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use objc2_web_kit::WKWebView;
    use tauri::webview::PlatformWebview;

    use super::{MAX_PNG_BYTES, SnapshotReply, checked_png};

    fn encode(image: &NSImage) -> Option<Vec<u8>> {
        let tiff = image.TIFFRepresentation()?;
        let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
        let properties = NSDictionary::new();
        let png = unsafe {
            bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &properties)
        }?;
        if png.len() > MAX_PNG_BYTES {
            return None;
        }
        checked_png(png.to_vec())
    }

    pub(super) fn capture(native: PlatformWebview, reply: SnapshotReply) {
        let Some(view) = (unsafe { native.inner().cast::<WKWebView>().as_ref() }) else {
            let _ = reply.send(None);
            return;
        };
        if view.isHiddenOrHasHiddenAncestor() {
            let _ = reply.send(None);
            return;
        }

        let reply = RefCell::new(Some(reply));
        let done = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            if let Some(reply) = reply.take() {
                let bytes = if error.is_null() {
                    unsafe { image.as_ref() }.and_then(encode)
                } else {
                    None
                };
                let _ = reply.send(bytes);
            }
        });
        unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &done) };
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod platform {
    use tauri::webview::PlatformWebview;

    use super::SnapshotReply;

    pub(super) fn capture(_native: PlatformWebview, reply: SnapshotReply) {
        let _ = reply.send(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_HEADER.to_vec();
        bytes.extend_from_slice(&13_u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn screenshot_payload_has_a_png_header_and_stays_within_both_limits() {
        let mut exact = header(320, 240);
        exact.resize(MAX_PNG_BYTES, 0);
        assert!(checked_png(exact.clone()).is_some());
        exact.push(0);
        assert!(checked_png(exact).is_none());
        assert!(checked_png(header(u32::MAX, u32::MAX)).is_none());
        assert!(checked_png(header(0, 100)).is_none());
        assert!(checked_png(vec![0; 24]).is_none());
    }
}
