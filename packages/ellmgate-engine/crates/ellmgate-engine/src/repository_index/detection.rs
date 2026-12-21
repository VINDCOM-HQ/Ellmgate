use std::ffi::OsStr;
use std::fs;
use std::path::Path;

const SOURCE_CONTROL: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".bzr",
    ".pijul",
    "_darcs",
    "_FOSSIL_",
    ".fslckout",
];
const PROJECT_FILES: &[&str] = &[
    "Cargo.toml",
    "CMakeLists.txt",
    "Makefile",
    "meson.build",
    "BUILD.bazel",
    "MODULE.bazel",
    "WORKSPACE.bazel",
    "package.json",
    "deno.json",
    "deno.jsonc",
    "go.mod",
    "go.work",
    "pyproject.toml",
    "setup.py",
    "Pipfile",
    "Gemfile",
    "composer.json",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
    "mix.exs",
    "pubspec.yaml",
    "Package.swift",
    "build.zig",
    "dune-project",
    "rebar.config",
    "flake.nix",
    ".gitlab-ci.yml",
    "Jenkinsfile",
    "azure-pipelines.yml",
    "bitbucket-pipelines.yml",
];
const CI_DIRECTORIES: &[&str] = &[".github", ".circleci", "bamboo-specs"];
const SOURCE_DIRECTORIES: &[&str] = &["src", "source", "Sources", "app", "lib", "include", "tests"];
const MAX_FILES_PER_DIRECTORY: usize = 256;

pub(super) fn source_control_entry(name: &OsStr) -> bool {
    name.to_str().is_some_and(|name| {
        SOURCE_CONTROL
            .iter()
            .any(|marker| marker.eq_ignore_ascii_case(name))
    })
}

fn has_project_marker(directory: &Path) -> bool {
    SOURCE_CONTROL.iter().any(|name| {
        fs::symlink_metadata(directory.join(name))
            .is_ok_and(|metadata| metadata.is_dir() || metadata.is_file())
    }) || PROJECT_FILES.iter().any(|name| {
        fs::symlink_metadata(directory.join(name)).is_ok_and(|metadata| metadata.is_file())
    }) || CI_DIRECTORIES.iter().any(|name| {
        fs::symlink_metadata(directory.join(name)).is_ok_and(|metadata| metadata.is_dir())
    })
}

fn looks_like_source(path: &Path) -> bool {
    super::languages::supports(path)
        || path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|extension| {
                matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "asm"
                        | "clj"
                        | "cljs"
                        | "cob"
                        | "dart"
                        | "ex"
                        | "exs"
                        | "f90"
                        | "fs"
                        | "fsx"
                        | "hs"
                        | "jl"
                        | "kt"
                        | "kts"
                        | "lisp"
                        | "lua"
                        | "m"
                        | "ml"
                        | "nim"
                        | "pas"
                        | "pl"
                        | "proto"
                        | "ps1"
                        | "r"
                        | "rkt"
                        | "scala"
                        | "sol"
                        | "sql"
                        | "svelte"
                        | "swift"
                        | "tf"
                        | "v"
                        | "vhd"
                        | "vue"
                        | "zig"
                )
            })
}

fn has_sources(directory: &Path) -> bool {
    fs::read_dir(directory).is_ok_and(|entries| {
        entries
            .take(MAX_FILES_PER_DIRECTORY)
            .flatten()
            .any(|entry| {
                entry.file_type().is_ok_and(|kind| kind.is_file())
                    && looks_like_source(Path::new(&entry.file_name()))
            })
    })
}

pub(super) fn is_code_workspace(directory: &Path) -> bool {
    if directory
        .components()
        .any(|component| source_control_entry(component.as_os_str()))
    {
        return false;
    }
    let home = crate::config::home();
    directory
        .ancestors()
        .take_while(|ancestor| {
            ancestor.to_str().is_some_and(|path| {
                !crate::project::is_root_or_home_with(path, &home, cfg!(windows))
            })
        })
        .any(has_project_marker)
        || has_sources(directory)
        || SOURCE_DIRECTORIES.iter().any(|name| {
            let child = directory.join(name);
            fs::symlink_metadata(&child).is_ok_and(|metadata| metadata.is_dir())
                && dunce::canonicalize(&child).is_ok_and(|resolved| resolved == child)
                && has_sources(&child)
        })
}
