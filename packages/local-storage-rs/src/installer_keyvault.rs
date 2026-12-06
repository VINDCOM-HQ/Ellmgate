use anyhow::{Context, Result};

type HelperRead = Option<std::result::Result<Option<Vec<u8>>, ()>>;

fn non_empty(value: String) -> Option<String> {
    Some(value.trim().to_string()).filter(|value| !value.is_empty())
}

fn resolve_value(
    helper: HelperRead,
    fallback: impl FnOnce() -> Result<Option<String>>,
) -> Result<Option<String>> {
    match helper {
        Some(Ok(Some(bytes))) => {
            return String::from_utf8(bytes)
                .map(non_empty)
                .context("an installer keystore value is not valid text");
        }
        Some(Ok(None)) => return Ok(None),
        Some(Err(())) | None => {}
    }
    fallback()
        .map(|value| value.and_then(non_empty))
        .context("could not read an installer value from the credential store")
}

#[cfg(feature = "os-keystore")]
fn read_credential_store(service: &str, key: &str) -> Result<Option<String>> {
    match keyring::Entry::new(service, key).and_then(|entry| entry.get_password()) {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(anyhow::Error::new(error)),
    }
}

#[cfg(not(feature = "os-keystore"))]
fn read_credential_store(_: &str, _: &str) -> Result<Option<String>> {
    Err(anyhow::anyhow!(crate::os_key_source::NO_OS_KEYSTORE))
}

#[cfg(target_os = "macos")]
fn read_with_helper(service: &str, key: &str) -> HelperRead {
    let helper = ellmgate_keychain_helper_client::KeychainHelper::discover()?;
    Some(helper.load(service, key).map_err(|_| ()))
}

#[cfg(not(target_os = "macos"))]
fn read_with_helper(_: &str, _: &str) -> HelperRead {
    None
}

#[cfg(feature = "insecure-test-storage")]
fn test_storage_active() -> bool {
    crate::insecure_test_storage::active()
}

#[cfg(not(feature = "insecure-test-storage"))]
fn test_storage_active() -> bool {
    false
}

pub fn read_installer_value(service: &str, key: &str) -> Result<Option<String>> {
    if test_storage_active() {
        return Ok(None);
    }
    resolve_value(read_with_helper(service, key), || {
        read_credential_store(service, key)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locked() -> Result<Option<String>> {
        Err(anyhow::anyhow!("locked"))
    }

    #[test]
    fn the_keychain_helper_answer_wins_and_its_failure_falls_back_to_the_credential_store() {
        let unreachable = locked;
        assert_eq!(
            resolve_value(Some(Ok(Some(b"  k1_A:pin  ".to_vec()))), unreachable).expect("value"),
            Some(String::from("k1_A:pin"))
        );
        assert_eq!(
            resolve_value(Some(Ok(None)), unreachable).expect("missing"),
            None
        );
        assert!(resolve_value(Some(Ok(Some(vec![0xff]))), unreachable).is_err());
        assert_eq!(
            resolve_value(Some(Err(())), || Ok(Some(String::from("k1_B:pin")))).expect("fallback"),
            Some(String::from("k1_B:pin"))
        );
    }

    #[test]
    fn the_credential_store_distinguishes_absent_blank_and_unreadable() {
        assert_eq!(
            resolve_value(None, || Ok(Some(String::from("k1_C:pin")))).expect("value"),
            Some(String::from("k1_C:pin"))
        );
        assert_eq!(
            resolve_value(None, || Ok(Some(String::from("   ")))).expect("blank"),
            None
        );
        assert_eq!(resolve_value(None, || Ok(None)).expect("absent"), None);
        assert!(resolve_value(None, locked).is_err());
    }
}
