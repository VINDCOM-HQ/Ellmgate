use std::path::{Path, PathBuf};

fn rust_sources(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir)
        .expect("source dir readable")
        .flatten()
    {
        let path = entry.path();
        if path.is_dir() {
            rust_sources(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn engine_source() -> Vec<(PathBuf, String)> {
    let mut files = Vec::new();
    rust_sources(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    files
        .into_iter()
        .map(|path| {
            let text = std::fs::read_to_string(&path).expect("engine source readable");
            (path, text)
        })
        .collect()
}

#[test]
fn the_engine_has_no_legacy_backend_or_proxy_fallback() {
    let forbidden = [
        concat!("ELLMGATE_ENGINE_", "BACKEND"),
        concat!("proxy::", "proxy"),
        concat!("Backend::", "spawn"),
        concat!("forward_", "backend"),
    ];
    let sources = engine_source();
    assert!(sources.len() > 100);
    for (path, text) in sources {
        for needle in forbidden {
            assert!(
                !text.contains(needle),
                "{} still references {needle}",
                path.display()
            );
        }
    }
}
