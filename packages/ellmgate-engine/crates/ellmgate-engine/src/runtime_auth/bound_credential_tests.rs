use ellmgate_safe_remove::ScratchDir;

use super::install_bound_credential;
use crate::runtime_auth::{CredentialTestGuard, bearer};
use crate::storage::{Storage, StorageBinding};

const TOKEN: &str = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1In0.c2ln";

fn binding(subject: &str) -> StorageBinding {
    StorageBinding {
        tenant_id: String::from("11111111-1111-4111-8111-111111111111"),
        issuer: String::from("https://console.example.com"),
        subject: subject.to_string(),
    }
}

fn storage(scratch: &ScratchDir) -> Storage {
    Storage::enterprise_at(scratch.path().join("storage"))
}

#[test]
fn a_bound_credential_binds_storage_to_its_user() {
    let _guard = CredentialTestGuard::new();
    let scratch = ScratchDir::new("bound-credential-ok").unwrap_or_else(|error| panic!("{error}"));
    let storage = storage(&scratch);
    let installed = install_bound_credential(&storage, TOKEN, binding("first"), u64::MAX);
    assert!(installed.is_ok(), "{installed:?}");
    assert_eq!(bearer(), Some(TOKEN.to_string()));
    assert_eq!(
        storage.bound_identity().map(|bound| bound.subject),
        Some(String::from("first"))
    );
}

#[test]
fn a_bound_credential_for_another_user_is_refused_and_drops_the_credential() {
    let _guard = CredentialTestGuard::new();
    let scratch =
        ScratchDir::new("bound-credential-switch").unwrap_or_else(|error| panic!("{error}"));
    let storage = storage(&scratch);
    assert!(install_bound_credential(&storage, TOKEN, binding("first"), u64::MAX).is_ok());
    assert!(install_bound_credential(&storage, TOKEN, binding("second"), u64::MAX).is_err());
    assert_eq!(bearer(), None);
    assert_eq!(
        storage.bound_identity().map(|bound| bound.subject),
        Some(String::from("first"))
    );
}

#[test]
fn a_malformed_credential_is_refused_before_storage_is_bound() {
    let _guard = CredentialTestGuard::new();
    let scratch =
        ScratchDir::new("bound-credential-garbage").unwrap_or_else(|error| panic!("{error}"));
    let storage = storage(&scratch);
    for garbage in ["", "a b", "line\nbreak"] {
        assert!(install_bound_credential(&storage, garbage, binding("first"), u64::MAX).is_err());
        assert_eq!(bearer(), None);
        assert_eq!(storage.bound_identity(), None);
    }
}
