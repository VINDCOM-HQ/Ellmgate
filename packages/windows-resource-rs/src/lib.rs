mod version_info;

use std::path::{Path, PathBuf};

pub use version_info::{Binary, COMPANY_NAME, ICON_ID, LEGAL_COPYRIGHT, PRODUCT_NAME, VersionInfo};

const RELEASE_ENV: &str = "ELLMGATE_RELEASE";

pub fn app_icon() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("desktop")
        .join("src-tauri")
        .join("icons")
        .join("prod")
        .join("icon.ico")
}

pub fn embed(bin_target: &str, binary: &Binary<'_>) -> Result<(), String> {
    println!("cargo:rerun-if-env-changed={RELEASE_ENV}");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return Ok(());
    }
    let icon = app_icon();
    println!("cargo:rerun-if-changed={}", icon.display());
    let info = VersionInfo::new(binary, ellmgate_product_version::current())?;
    let out_dir = std::env::var("OUT_DIR")
        .map(PathBuf::from)
        .map_err(|error| format!("OUT_DIR is not set; run the build through cargo: {error}"))?;
    let script = out_dir.join(format!("{bin_target}-version.rc"));
    std::fs::write(&script, info.rc_source(&icon))
        .map_err(|error| format!("could not write {}: {error}", script.display()))?;
    match compile(&script, bin_target) {
        Ok(()) => Ok(()),
        Err(reason) if release_requested() => Err(reason),
        Err(reason) => {
            println!("cargo:warning={reason}; this development build has no version resource");
            Ok(())
        }
    }
}

fn release_requested() -> bool {
    std::env::var(RELEASE_ENV).is_ok_and(|value| value.trim() == "1")
}

#[cfg(windows)]
fn compile(script: &Path, bin_target: &str) -> Result<(), String> {
    match embed_resource::compile_for(script, [bin_target], embed_resource::NONE) {
        embed_resource::CompilationResult::Ok => Ok(()),
        other => Err(format!(
            "the Windows version resource for {bin_target} was not compiled: {other:?}"
        )),
    }
}

#[cfg(not(windows))]
fn compile(_script: &Path, bin_target: &str) -> Result<(), String> {
    Err(format!(
        "the Windows version resource for {bin_target} can only be compiled on a Windows host"
    ))
}
