use std::path::Path;

pub struct ManagedView {
    dir: String,
    readable: Vec<String>,
}

fn safe(path: &Path) -> Result<String, String> {
    let text = path
        .to_str()
        .ok_or_else(|| String::from("the provisioned folder path is not valid UTF-8"))?;
    if !text.starts_with('/') && !Path::new(text).is_absolute() {
        return Err(String::from("the provisioned folder path is not absolute"));
    }
    if !super::macos::path_is_dsl_safe(text) || text.split(['/', '\\']).any(|part| part == "..") {
        return Err(String::from(
            "the provisioned folder path contains characters the sandbox cannot express",
        ));
    }
    Ok(text.to_string())
}

impl ManagedView {
    pub fn for_provisioned(dir: &Path) -> Result<Self, String> {
        let dir = safe(dir)?;
        let skills = safe(Path::new(&format!("{}/skills", dir.trim_end_matches('/'))))?;
        Ok(Self {
            dir,
            readable: vec![skills],
        })
    }
}

fn before_command(args: Vec<String>, extra: Vec<String>) -> Vec<String> {
    let separator = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    let mut out = Vec::with_capacity(args.len() + extra.len());
    out.extend_from_slice(&args[..separator]);
    out.extend(extra);
    out.extend_from_slice(&args[separator..]);
    out
}

fn within(path: &str, root: &str) -> bool {
    let root = root.trim_end_matches('/');
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

pub fn hide_in_linux(
    binary: &str,
    args: Vec<String>,
    view: &ManagedView,
    home: &str,
) -> Vec<String> {
    let backend = Path::new(binary)
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut extra: Vec<String> = Vec::new();
    if args.first().map(String::as_str) == Some(super::landlock::SUBCOMMAND) {
        for path in &view.readable {
            extra.push(String::from(super::landlock::READ_FLAG));
            extra.push(path.clone());
        }
        return before_command(args, extra);
    }
    if backend == "firejail" {
        if !within(&view.dir, home) {
            extra.push(format!("--blacklist={}", view.dir));
            return before_command(args, extra);
        }
        for path in &view.readable {
            extra.push(format!("--whitelist={path}"));
            extra.push(format!("--read-only={path}"));
        }
        return before_command(args, extra);
    }
    extra.push(String::from("--tmpfs"));
    extra.push(view.dir.clone());
    for path in &view.readable {
        extra.push(String::from("--ro-bind-try"));
        extra.push(path.clone());
        extra.push(path.clone());
    }
    before_command(args, extra)
}

pub fn hide_private_root_in_profile(profile: String, private_root: &str) -> String {
    let root = private_root.trim_end_matches('/');
    if !super::macos::path_is_dsl_safe(root) || root.split('/').any(|part| part == "..") {
        return profile;
    }
    let mut lines = vec![profile];
    for name in ellmgate_local_storage::layout::SANDBOX_HIDDEN_DIRS {
        lines.push(format!("(deny file-read* (subpath \"{root}/{name}\"))"));
        lines.push(format!("(deny file-write* (subpath \"{root}/{name}\"))"));
    }
    lines.extend(super::harness_checks::seatbelt_lines(root));
    lines.join(
        "
",
    )
}

pub fn refuse_covering_roots(view: &ManagedView, roots: &[String]) -> Result<(), String> {
    match roots.iter().find(|root| within(&view.dir, root)) {
        Some(root) => Err(format!(
            "the sandbox would let commands write {root}, which contains the managed configuration folder; choose a narrower workspace or allowed path"
        )),
        None => Ok(()),
    }
}

fn ancestors(dir: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut current = dir.trim_end_matches('/');
    while let Some(index) = current.rfind('/') {
        current = &current[..index];
        found.push(if current.is_empty() {
            String::from("/")
        } else {
            current.to_string()
        });
    }
    found
}

pub fn hide_in_profile(profile: String, view: &ManagedView) -> String {
    let mut lines = vec![
        profile,
        format!("(deny file-read* (subpath \"{}\"))", view.dir),
        format!("(deny file-write* (subpath \"{}\"))", view.dir),
    ];
    for ancestor in ancestors(&view.dir) {
        lines.push(format!("(deny file-write* (literal \"{ancestor}\"))"));
    }
    for path in &view.readable {
        lines.push(format!("(allow file-read* (subpath \"{path}\"))"));
    }
    lines.join("\n")
}

#[cfg(test)]
#[path = "managed_view_tests.rs"]
mod tests;
