use gtk::{gdk::Rectangle, prelude::*};
use tauri::{Rect, Webview};
use webkit2gtk::WebView;

const OVERLAY: &str = "ellmgate-project-preview-layout";
const PREVIEW_GEOMETRY: &str = "ellmgate-project-preview-geometry";

fn attach_to_overlay(view: &WebView) -> Option<gtk::Overlay> {
    let parent = view.parent()?;
    if let Ok(overlay) = parent.clone().downcast::<gtk::Overlay>() {
        return (overlay.widget_name() == OVERLAY).then_some(overlay);
    }
    let group = parent.downcast::<gtk::Box>().ok()?;
    let siblings: Vec<_> = group
        .children()
        .into_iter()
        .filter(|child| child != view.upcast_ref::<gtk::Widget>())
        .collect();
    let overlay = siblings
        .iter()
        .find(|child| child.widget_name() == OVERLAY)
        .and_then(|child| child.clone().downcast::<gtk::Overlay>().ok())
        .or_else(|| {
            let main = siblings.into_iter().find(|child| child.is::<WebView>())?;
            let overlay = gtk::Overlay::new();
            overlay.set_widget_name(OVERLAY);
            overlay.connect_get_child_position(|_, child| unsafe {
                child
                    .data::<Rectangle>(PREVIEW_GEOMETRY)
                    .map(|bounds| *bounds.as_ref())
            });
            group.remove(&main);
            overlay.add(&main);
            group.pack_start(&overlay, true, true, 0);
            overlay.show();
            Some(overlay)
        })?;
    group.remove(view);
    overlay.add_overlay(view);
    view.set_halign(gtk::Align::Fill);
    view.set_valign(gtk::Align::Fill);
    view.set_no_show_all(true);
    Some(overlay)
}

pub(super) async fn place(preview: &Webview, bounds: Option<Rect>) -> bool {
    let (send, receive) = tokio::sync::oneshot::channel();
    if preview
        .with_webview(move |native| {
            let view = native.inner();
            let placed = if let Some(bounds) = bounds {
                attach_to_overlay(&view).is_some_and(|overlay| {
                    let scale = f64::from(view.scale_factor().max(1));
                    let position = bounds.position.to_logical::<i32>(scale);
                    let size = bounds.size.to_logical::<i32>(scale);
                    let bounds = Rectangle::new(position.x, position.y, size.width, size.height);
                    unsafe { view.set_data(PREVIEW_GEOMETRY, bounds) };
                    view.show();
                    overlay.queue_resize();
                    true
                })
            } else {
                view.hide();
                true
            };
            let _ = send.send(placed);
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
