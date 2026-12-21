pub const READS_DOTENV: bool = cfg!(debug_assertions);

#[cfg(debug_assertions)]
pub fn load_development_dotenv() {
    let _ = dotenvy::dotenv();
}

#[cfg(not(debug_assertions))]
pub fn load_development_dotenv() {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn rust_files(dir: &Path, found: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                rust_files(&path, found);
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                found.push(path);
            }
        }
    }

    #[test]
    fn only_debug_builds_read_a_dotenv_file() {
        assert_eq!(READS_DOTENV, cfg!(debug_assertions));
    }

    #[test]
    fn no_other_gateway_source_loads_a_dotenv_file() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        rust_files(&src, &mut files);
        let this_file = src.join("dev_dotenv.rs");
        let offenders: Vec<String> = files
            .iter()
            .filter(|path| **path != this_file)
            .filter(|path| {
                std::fs::read_to_string(path).is_ok_and(|text| text.contains("dotenvy::dotenv"))
            })
            .map(|path| path.display().to_string())
            .collect();
        assert!(
            offenders.is_empty(),
            "load .env only through dev_dotenv: {offenders:?}"
        );
    }
}
