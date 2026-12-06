#[path = "src/semver.rs"]
mod semver;

use serde_json::Value;
use std::error::Error;
use std::path::{Path, PathBuf};

const VERSION_ENV: &str = "ELLMGATE_VERSION";
const RELEASE_ENV: &str = "ELLMGATE_RELEASE";
const LOCAL_BUILD: &str = "local";
const CHANNELS: &[&str] = &["dev", "beta", "stable"];

struct ReleaseFile {
    product: String,
    channel: String,
    api_version: u64,
    api_revision: u64,
    client_api_min: u64,
    client_api_max: u64,
    provisioning_format: u64,
}

fn version_file() -> Result<PathBuf, Box<dyn Error>> {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR")?;
    Ok(Path::new(&manifest_dir)
        .join("..")
        .join("..")
        .join("release")
        .join("version.json"))
}

fn field<'a>(value: &'a Value, path: &[&str]) -> Result<&'a Value, Box<dyn Error>> {
    path.iter()
        .try_fold(value, |current, key| current.get(key))
        .ok_or_else(|| format!("release/version.json has no {}", path.join(".")).into())
}

fn text_field(value: &Value, path: &[&str]) -> Result<String, Box<dyn Error>> {
    field(value, path)?
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("release/version.json {} is not a string", path.join(".")).into())
}

fn number_field(value: &Value, path: &[&str]) -> Result<u64, Box<dyn Error>> {
    field(value, path)?
        .as_u64()
        .filter(|number| *number >= 1 && *number <= u64::from(u32::MAX))
        .ok_or_else(|| {
            format!(
                "release/version.json {} is not a positive integer",
                path.join(".")
            )
            .into()
        })
}

fn read_release_file(path: &Path) -> Result<ReleaseFile, Box<dyn Error>> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let value: Value = serde_json::from_str(&text)?;
    let file = ReleaseFile {
        product: text_field(&value, &["product"])?,
        channel: text_field(&value, &["channel"])?,
        api_version: number_field(&value, &["api", "version"])?,
        api_revision: number_field(&value, &["api", "revision"])?,
        client_api_min: number_field(&value, &["clientApi", "min"])?,
        client_api_max: number_field(&value, &["clientApi", "max"])?,
        provisioning_format: number_field(&value, &["provisioningFormat"])?,
    };
    validate(&file)?;
    Ok(file)
}

fn validate(file: &ReleaseFile) -> Result<(), Box<dyn Error>> {
    let product = semver::parse(&file.product)
        .map_err(|error| format!("release/version.json product: {error}"))?;
    if product.is_pre_release() || product.has_build_metadata() {
        return Err(format!(
            "release/version.json product {} must be MAJOR.MINOR.PATCH",
            product.as_str()
        )
        .into());
    }
    if !CHANNELS.contains(&file.channel.as_str()) {
        return Err(format!(
            "release/version.json channel {:?} is not dev, beta or stable",
            file.channel
        )
        .into());
    }
    if file.client_api_min > file.client_api_max {
        return Err("release/version.json clientApi.min is greater than clientApi.max".into());
    }
    Ok(())
}

fn stamped_version() -> Result<Option<String>, Box<dyn Error>> {
    let stamped = std::env::var(VERSION_ENV).unwrap_or_default();
    let trimmed = stamped.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let version = semver::parse(trimmed).map_err(|error| format!("{VERSION_ENV}: {error}"))?;
    Ok(Some(version.as_str().to_string()))
}

fn release_requested() -> bool {
    std::env::var(RELEASE_ENV).is_ok_and(|value| value.trim() == "1")
}

fn resolve_version(file: &ReleaseFile) -> Result<String, Box<dyn Error>> {
    match stamped_version()? {
        Some(version) => Ok(version),
        None if release_requested() => Err(format!(
            "{RELEASE_ENV}=1 needs {VERSION_ENV} to be set to the release version"
        )
        .into()),
        None => Ok(format!("{}+{LOCAL_BUILD}", file.product)),
    }
}

fn generated(file: &ReleaseFile, version: &str) -> String {
    [
        format!("pub const PRODUCT_VERSION: &str = {version:?};"),
        format!("pub const RELEASE_LINE: &str = {:?};", file.product),
        format!("pub const CHANNEL: &str = {:?};", file.channel),
        format!("pub const API_VERSION: u32 = {};", file.api_version),
        format!("pub const API_REVISION: u32 = {};", file.api_revision),
        format!(
            "pub const CLIENT_API: ClientApiRange = ClientApiRange {{ min: {}, max: {} }};",
            file.client_api_min, file.client_api_max
        ),
        format!(
            "pub const PROVISIONING_FORMAT: u32 = {};",
            file.provisioning_format
        ),
        String::new(),
    ]
    .join("\n")
}

fn main() -> Result<(), Box<dyn Error>> {
    let path = version_file()?;
    println!("cargo:rerun-if-changed={}", path.display());
    println!("cargo:rerun-if-env-changed={VERSION_ENV}");
    println!("cargo:rerun-if-env-changed={RELEASE_ENV}");
    let file = read_release_file(&path)?;
    let version = resolve_version(&file)?;
    let out_dir = std::env::var("OUT_DIR")?;
    std::fs::write(
        Path::new(&out_dir).join("product_version.rs"),
        generated(&file, &version),
    )?;
    Ok(())
}
