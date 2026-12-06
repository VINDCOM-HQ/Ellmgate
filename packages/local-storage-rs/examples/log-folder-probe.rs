use std::io::Write;

fn main() {
    let folder = ellmgate_local_storage::layout::choose_client_log_folder();
    let dir = folder
        .dir
        .map_or_else(|| String::from("none"), |dir| dir.display().to_string());
    let fallback = folder.fallback.map_or("none", |fallback| fallback.reason());
    let notice = folder.notice.unwrap_or_default();
    let _ = writeln!(
        std::io::stdout(),
        "dir={dir}\nfallback={fallback}\nnotice={notice}"
    );
}
