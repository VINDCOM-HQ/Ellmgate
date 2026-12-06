const ANCHOR_OPENING: &str = "<a href=\"";
const EXTERNAL_ANCHOR_OPENING: &str =
    "<a class=\"external-link\" target=\"_blank\" rel=\"noopener noreferrer\" href=\"";

fn render_options() -> comrak::Options<'static> {
    comrak::Options {
        extension: comrak::options::Extension {
            autolink: true,
            strikethrough: true,
            table: true,
            tasklist: true,
            ..Default::default()
        },
        ..Default::default()
    }
}

pub(crate) fn render_markdown(source: &str) -> String {
    comrak::markdown_to_html(source, &render_options())
        .replace(ANCHOR_OPENING, EXTERNAL_ANCHOR_OPENING)
}

#[tauri::command]
#[specta::specta]
pub async fn render_markdown_html(markdown: String) -> Result<String, crate::ipc_error::IpcError> {
    Ok(render_markdown(&markdown))
}

#[cfg(test)]
#[path = "markdown_render_tests.rs"]
mod tests;
