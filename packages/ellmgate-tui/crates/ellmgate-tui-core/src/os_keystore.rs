use ellmgate_keychain_helper_client::KeychainHelper;

#[derive(Debug, Eq, PartialEq)]
pub enum HelperRead {
    Value(String),
    Missing,
    Unavailable,
}

pub fn discover() -> Option<KeychainHelper> {
    if cfg!(target_os = "macos") {
        KeychainHelper::discover()
    } else {
        None
    }
}

pub fn read(helper: Option<&KeychainHelper>, service: &str, key: &str) -> HelperRead {
    let Some(helper) = helper else {
        return HelperRead::Unavailable;
    };
    match helper.load(service, key) {
        Ok(Some(bytes)) => match String::from_utf8(bytes) {
            Ok(value) => HelperRead::Value(value),
            Err(_) => HelperRead::Unavailable,
        },
        Ok(None) => HelperRead::Missing,
        Err(_) => HelperRead::Unavailable,
    }
}

pub fn remove(helper: Option<&KeychainHelper>, service: &str, key: &str) -> bool {
    helper.is_some_and(|helper| helper.delete(service, key).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use ellmgate_keychain_helper_client::HelperDiscovery;
    #[cfg(unix)]
    use std::path::PathBuf;

    #[cfg(unix)]
    const STORE_AND_LOAD: &str = "case \"$1\" in\n\
         store) cat > \"$store/$2.$3\" ;;\n\
         load) [ -f \"$store/$2.$3\" ] || exit 4; cat \"$store/$2.$3\" ;;\n\
         *) exit 2 ;;\nesac";

    #[cfg(unix)]
    fn install_executable_out_of_process(path: &std::path::Path, script: &str) {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut writer = Command::new("/bin/sh")
            .args(["-c", "umask 077 && cat > \"$1\" && chmod 0755 \"$1\"", "sh"])
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .expect("spawn the mock keychain helper writer");
        writer
            .stdin
            .take()
            .expect("writer stdin")
            .write_all(script.as_bytes())
            .expect("send the mock keychain helper script");
        assert!(
            writer
                .wait()
                .expect("wait for the mock keychain helper writer")
                .success(),
            "the mock keychain helper writer failed"
        );
    }

    #[cfg(unix)]
    fn mock_helper(name: &str, behaviour: &str) -> (PathBuf, KeychainHelper) {
        let directory = std::env::temp_dir().join(format!(
            "ellmgate-tui-core-keystore-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(directory.join("items")).expect("mock keychain directory");
        let binary = directory.join("ellmgate-keychain-helper");
        install_executable_out_of_process(
            &binary,
            &format!(
                "#!/bin/sh\nstore='{}'\n{behaviour}\n",
                directory.join("items").display()
            ),
        );
        let helper = HelperDiscovery {
            executable_dir: None,
            install_dir: None,
            env_override: Some(binary),
            managed: false,
            current_uid: unsafe { libc::getuid() },
            trusted_owner_uid: 0,
        }
        .resolve()
        .expect("the mock keychain helper resolves");
        (directory, helper)
    }

    #[cfg(unix)]
    #[test]
    fn mock_helpers_written_while_other_threads_spawn_still_run() {
        let workers: Vec<_> = (0..8)
            .map(|worker| {
                std::thread::spawn(move || {
                    (0..12)
                        .map(|round| {
                            let (directory, helper) =
                                mock_helper(&format!("busy-{worker}-{round}"), STORE_AND_LOAD);
                            std::fs::write(
                                directory.join("items").join("ellmgate-tui.probe"),
                                "seen",
                            )
                            .expect("seed");
                            let outcome = read(Some(&helper), "ellmgate-tui", "probe");
                            let _ = std::fs::remove_dir_all(&directory);
                            outcome
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        for worker in workers {
            for outcome in worker.join().expect("worker thread") {
                assert_eq!(outcome, HelperRead::Value(String::from("seen")));
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_stored_value_is_returned_byte_for_byte() {
        let (directory, helper) = mock_helper("value", STORE_AND_LOAD);
        std::fs::write(
            directory
                .join("items")
                .join("ellmgate-tui.admin-console-url"),
            "https://console.example  ",
        )
        .expect("seed");
        assert_eq!(
            read(Some(&helper), "ellmgate-tui", "admin-console-url"),
            HelperRead::Value(String::from("https://console.example  "))
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_absent_item_is_missing_rather_than_unavailable() {
        let (_directory, helper) = mock_helper("absent", "exit 4");
        assert_eq!(
            read(Some(&helper), "ellmgate-tui", "config-signing-public-key"),
            HelperRead::Missing
        );
    }

    #[test]
    fn an_absent_helper_leaves_the_in_process_path_in_charge() {
        assert_eq!(
            read(None, "ellmgate-tui", "config-signing-public-key"),
            HelperRead::Unavailable
        );
        assert!(!remove(None, "ellmgate-tui", "config-signing-public-key"));
    }

    #[cfg(unix)]
    #[test]
    fn a_refusing_or_absent_helper_leaves_the_in_process_path_in_charge() {
        let (_directory, helper) = mock_helper("refusing", "exit 1");
        assert_eq!(
            read(Some(&helper), "ellmgate-tui", "config-signing-public-key"),
            HelperRead::Unavailable
        );
        assert_eq!(
            read(None, "ellmgate-tui", "config-signing-public-key"),
            HelperRead::Unavailable
        );
        assert!(!remove(None, "ellmgate-tui", "config-signing-public-key"));
        assert!(!remove(
            Some(&helper),
            "ellmgate-tui",
            "config-signing-public-key"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn a_deleted_item_reports_success_so_the_in_process_path_is_skipped() {
        let (directory, helper) = mock_helper(
            "delete",
            "case \"$1\" in\n\
             delete) rm -f \"$store/$2.$3\" ;;\n\
             *) exit 2 ;;\nesac",
        );
        let item = directory
            .join("items")
            .join("ellmgate-tui.enterprise-tokens-v1");
        std::fs::write(&item, "bundle").expect("seed");
        assert!(remove(
            Some(&helper),
            "ellmgate-tui",
            "enterprise-tokens-v1"
        ));
        assert!(!item.exists());
    }
}
