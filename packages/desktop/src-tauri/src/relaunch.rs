use std::ffi::OsString;

use tauri::{AppHandle, Manager};

const DEEP_LINK_SCHEME: &str = "ellmgate:";

fn is_deep_link(arg: &OsString) -> bool {
    arg.to_string_lossy()
        .trim()
        .to_ascii_lowercase()
        .starts_with(DEEP_LINK_SCHEME)
}

pub(crate) fn clean_args(args: impl IntoIterator<Item = OsString>) -> Vec<OsString> {
    args.into_iter().filter(|arg| !is_deep_link(arg)).collect()
}

pub(crate) fn clean_env(mut env: tauri::Env) -> tauri::Env {
    env.args_os = clean_args(std::mem::take(&mut env.args_os));
    env
}

#[tauri::command]
#[specta::specta]
pub fn relaunch_clean(app: AppHandle) {
    crate::startup::stop_engine(&app);
    let env = clean_env(app.env());
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        handle.cleanup_before_exit();
        tauri::process::restart(&env);
    });
    if scheduled.is_err() {
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cleaned_environment_keeps_the_binary_path_and_drops_deep_links() {
        let mut env = tauri::Env::default();
        env.args_os = [
            "/opt/ellmgate/ellmgate",
            "ellmgate://enroll?console=x#token=egt_secret",
        ]
        .map(OsString::from)
        .to_vec();
        assert_eq!(
            clean_env(env).args_os,
            vec![OsString::from("/opt/ellmgate/ellmgate")]
        );
    }

    #[test]
    fn drops_every_deep_link_argument_and_keeps_the_rest() {
        let args = [
            "--flag",
            "ellmgate://enroll?console=https%3A%2F%2Fc.example#token=egt_secret",
            "ELLMGATE://Enroll?console=x#token=egt_other",
            " ellmgate:other",
            "C:\\work\\project",
        ]
        .map(OsString::from);
        assert_eq!(
            clean_args(args),
            vec![
                OsString::from("--flag"),
                OsString::from("C:\\work\\project")
            ]
        );
    }
}
