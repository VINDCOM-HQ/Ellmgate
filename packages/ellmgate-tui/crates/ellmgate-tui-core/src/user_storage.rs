use std::path::PathBuf;

use anyhow::Result;
use ellmgate_local_storage::user_credentials;
use ellmgate_local_storage::{Binding, SecureStore};

const USER_STORE_ISSUER: &str = "ellmgate-tui-credentials";

pub fn data_root() -> Option<PathBuf> {
    user_credentials::data_root()
}

pub fn os_user() -> Option<String> {
    user_credentials::os_user()
}

pub fn user_store_binding(deployment: &str) -> Result<Binding> {
    user_credentials::binding(USER_STORE_ISSUER, deployment)
}

pub fn app_data_root() -> Option<PathBuf> {
    user_credentials::app_data_root()
}

pub fn user_store_root(deployment: &str) -> Result<PathBuf> {
    user_credentials::store_root(USER_STORE_ISSUER, deployment)
}

pub fn open_user_store(deployment: &str) -> Result<SecureStore> {
    user_credentials::open(USER_STORE_ISSUER, deployment)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_user_store_binding_stays_on_its_established_keychain_account() {
        let binding =
            user_credentials::binding_for(USER_STORE_ISSUER, "https://console.example", "alice")
                .unwrap();
        assert_eq!(
            binding.namespace().unwrap(),
            "1ec01a5d5baa77f7abf949e4f3da72a4a65961b1b308dfae4fd35a8cd8ea9078"
        );
        assert_eq!(user_credentials::CREDENTIALS_DIRECTORY, "credentials");
    }

    #[test]
    fn a_test_build_never_hands_out_the_real_credential_root() {
        let real = ellmgate_local_storage::real_data_guard::is_real_user_data;
        match std::panic::catch_unwind(data_root) {
            Ok(Some(root)) => assert!(!real(&root)),
            Ok(None) => {}
            Err(_) => {
                assert!(!ellmgate_local_storage::real_data_guard::real_user_data_roots().is_empty())
            }
        }
        if let Ok(Ok(store_root)) =
            std::panic::catch_unwind(|| user_store_root("http://localhost:5000"))
        {
            assert!(!real(&store_root));
        }
    }
}
