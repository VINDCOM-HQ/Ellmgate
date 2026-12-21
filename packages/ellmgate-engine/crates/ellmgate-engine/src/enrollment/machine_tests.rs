use std::collections::HashMap;
use std::sync::Mutex;

use super::*;
use crate::enrollment::machine_enroll::{EnrollOptions, enroll_machine};
use crate::enrollment::mak_keys::fake::FakeMakProvider;
use crate::enrollment::record::parse_record;
use crate::enrollment::test_console::{self, DEPLOYMENT, ENROLLMENT, Mode, TOKEN};

#[test]
fn an_isolated_engine_cannot_modify_the_host_machine() {
    assert!(!SystemEnv.elevated());
    assert!(machine_path(MACHINE_RECORD_FILE).is_err());
}

pub(in crate::enrollment) fn pinned_console_key() -> crate::config_signature::PublicKey {
    let (kid, public_key) = test_console::signing_public_key();
    crate::config_signature::PublicKey { kid, public_key }
}

pub(in crate::enrollment) struct FakeEnv {
    pub(in crate::enrollment) elevated: bool,
    pub(in crate::enrollment) policy: Option<MachinePolicy>,
    pub(in crate::enrollment) documents: Mutex<HashMap<String, Vec<u8>>>,
    pub(in crate::enrollment) record_rejected: bool,
    pub(in crate::enrollment) token: Mutex<Option<Vec<u8>>>,
    pub(in crate::enrollment) token_taken: Mutex<bool>,
    pub(in crate::enrollment) token_rejected: bool,
    pub(in crate::enrollment) write_fails: bool,
    pub(in crate::enrollment) write_fails_for: Option<&'static str>,
    pub(in crate::enrollment) remove_fails: bool,
    pub(in crate::enrollment) device: Mutex<Option<(String, [u8; 32])>>,
    pub(in crate::enrollment) device_store_fails: bool,
    pub(in crate::enrollment) mak: FakeMakProvider,
}

impl FakeEnv {
    pub(in crate::enrollment) fn new(console_url: &str) -> Self {
        Self {
            elevated: true,
            policy: Some(MachinePolicy {
                console_url: console_url.to_string(),
                expected_deployment_id: Some(String::from(DEPLOYMENT)),
                pinned_keys: vec![pinned_console_key()],
                allow_user_enrollment: false,
                proxy_url: None,
                proxy_bypass: Vec::new(),
                trusted_ca_certificates: Vec::new(),
            }),
            documents: Mutex::new(HashMap::new()),
            record_rejected: false,
            token: Mutex::new(Some(format!("{TOKEN}\r\n").into_bytes())),
            token_taken: Mutex::new(false),
            token_rejected: false,
            write_fails: false,
            write_fails_for: None,
            remove_fails: false,
            device: Mutex::new(None),
            device_store_fails: false,
            mak: FakeMakProvider::new(),
        }
    }

    pub(in crate::enrollment) fn taken(&self) -> bool {
        self.token_taken.lock().map(|taken| *taken).unwrap_or(false)
    }

    pub(in crate::enrollment) fn document(&self, file: &str) -> Option<Vec<u8>> {
        self.documents
            .lock()
            .ok()
            .and_then(|documents| documents.get(file).cloned())
    }

    pub(in crate::enrollment) fn json(&self, file: &str) -> Option<Value> {
        self.document(file)
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    }

    pub(in crate::enrollment) fn stored_record(&self) -> Option<Vec<u8>> {
        self.document(MACHINE_RECORD_FILE)
    }

    pub(in crate::enrollment) fn put(&self, file: &str, bytes: Vec<u8>) {
        if let Ok(mut documents) = self.documents.lock() {
            documents.insert(file.to_string(), bytes);
        }
    }
}

impl MachineEnv for FakeEnv {
    fn elevated(&self) -> bool {
        self.elevated
    }

    fn policy(&self) -> Option<MachinePolicy> {
        self.policy.clone()
    }

    fn record(&self, console: &AdminConsole) -> MachineRecord {
        if self.record_rejected {
            return MachineRecord::Rejected;
        }
        match self.stored_record() {
            None => MachineRecord::Absent,
            Some(bytes) => parse_record(&bytes, console, RecordSource::Machine, now_seconds())
                .map_or(MachineRecord::Rejected, MachineRecord::Verified),
        }
    }

    fn read_document(&self, file: &str) -> Result<Option<Vec<u8>>, ()> {
        if self.record_rejected && file == MACHINE_RECORD_FILE {
            return Err(());
        }
        Ok(self.document(file))
    }

    fn write_document(&self, file: &str, bytes: &[u8]) -> anyhow::Result<()> {
        if self.write_fails || self.write_fails_for == Some(file) {
            anyhow::bail!("directory is writable by users");
        }
        self.put(file, bytes.to_vec());
        Ok(())
    }

    fn remove_document(&self, file: &str) -> anyhow::Result<bool> {
        if self.remove_fails {
            anyhow::bail!("access denied");
        }
        Ok(self
            .documents
            .lock()
            .map(|mut documents| documents.remove(file).is_some())
            .unwrap_or(false))
    }

    fn take_token(&self, _: &Path) -> Result<TakenToken, TokenFileError> {
        let bytes = self.token.lock().ok().and_then(|mut token| token.take());
        let Some(bytes) = bytes else {
            return Err(TokenFileError::NotOpened(String::from("missing")));
        };
        if let Ok(mut taken) = self.token_taken.lock() {
            *taken = true;
        }
        if self.token_rejected {
            return Err(TokenFileError::Rejected(String::from("owner")));
        }
        Ok(TakenToken::from_bytes(bytes))
    }

    fn save_device_key(
        &self,
        _: &AdminConsole,
        enrollment_id: &str,
        key: &DeviceSigningKey,
    ) -> anyhow::Result<()> {
        if let Ok(mut device) = self.device.lock() {
            *device = Some((enrollment_id.to_string(), *key.seed()));
        }
        Ok(())
    }

    fn load_device_key(&self, _: &AdminConsole) -> Option<DeviceKey> {
        let (enrollment_id, seed) = self.device.lock().ok()?.clone()?;
        Some(DeviceKey {
            enrollment_id,
            key: DeviceSigningKey::from_test_seed(seed),
        })
    }

    fn machine_device_key(&self, console: &AdminConsole) -> Result<Option<DeviceKey>, ()> {
        if self.device_store_fails {
            return Err(());
        }
        Ok(self.load_device_key(console))
    }

    fn forget_device_key(&self, _: &AdminConsole) {
        if let Ok(mut device) = self.device.lock() {
            *device = None;
        }
    }

    fn mak(&self) -> &dyn MakProvider {
        &self.mak
    }
}

pub(in crate::enrollment) fn token_path() -> &'static Path {
    Path::new("C:\\ProgramData\\Ellmgate-token.txt")
}

pub(in crate::enrollment) fn without_mak(console_url: &str) -> FakeEnv {
    let mut env = FakeEnv::new(console_url);
    env.mak.supported = false;
    env
}

#[test]
fn token_files_hold_exactly_one_line() {
    assert!(parse_token_file(TOKEN.as_bytes()).is_some());
    assert!(parse_token_file(format!("{TOKEN}\n").as_bytes()).is_some());
    assert!(parse_token_file(format!("{TOKEN}\r\n").as_bytes()).is_some());
    for invalid in [
        format!("{TOKEN}\n\n"),
        format!("{TOKEN}\nsecond"),
        format!(" {TOKEN}"),
        format!("{TOKEN} "),
        String::from(""),
    ] {
        assert!(
            parse_token_file(invalid.as_bytes()).is_none(),
            "{invalid:?}"
        );
    }
    assert!(parse_token_file(&[0xff, 0xfe]).is_none());
}

#[tokio::test]
async fn machine_enrolment_writes_an_mdm_record_after_full_verification() {
    let mock = test_console::start(Mode::Accept).await;
    let env = without_mak(&mock.url);
    let status = enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    assert_eq!(status["state"], "enrolled");
    assert_eq!(status["source"], "mdm");
    assert_eq!(status["enrollmentId"], ENROLLMENT);
    assert_eq!(status["attestation"], "none");
    assert!(env.taken());
    let record = env.json(MACHINE_RECORD_FILE).expect("record");
    assert_eq!(record["source"], "mdm");
    assert_eq!(record["deploymentId"], DEPLOYMENT);
    assert!(
        env.load_device_key(&AdminConsole::parse(&mock.url).expect("console"))
            .is_some()
    );
    let user_keys = env
        .json(MACHINE_USER_KEYS_FILE)
        .expect("user-keys document");
    assert_eq!(user_keys["enrollmentId"], ENROLLMENT);
    assert_eq!(
        user_keys["osAccountSalt"].as_str().map(str::len),
        Some(43),
        "a 32-byte salt"
    );
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
    let again = without_mak(&mock.url);
    again.put(MACHINE_RECORD_FILE, env.stored_record().expect("record"));
    if let Ok(mut token) = again.token.lock() {
        *token = Some(b"garbage".to_vec());
    }
    let status = enroll_machine(&again, token_path(), EnrollOptions::default())
        .await
        .expect("idempotent");
    assert_eq!(status["state"], "enrolled");
    assert!(
        again.taken(),
        "the token file is deleted even when nothing is redeemed"
    );
    assert_eq!(mock.seen.lock().expect("seen").enroll_bodies.len(), 1);
}

#[tokio::test]
async fn a_windows_enrolment_registers_its_mak_and_writes_both_machine_documents() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    let status = enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    assert_eq!(status["attestation"], "tpm");
    let body = mock.seen.lock().expect("seen").enroll_bodies[0].clone();
    assert_eq!(body["v"], 2);
    assert_eq!(body["mak"]["protection"], "tpm");
    let attestation = env
        .json(MACHINE_ATTESTATION_FILE)
        .expect("attestation document");
    assert_eq!(attestation["enrollmentId"], ENROLLMENT);
    assert_eq!(attestation["provider"], "platform");
    let names = env.mak.names();
    assert_eq!(names.len(), 1);
    assert_eq!(attestation["keyName"], names[0].as_str());
    let digest = hex::encode(&sha2::Sha256::digest(DEPLOYMENT.as_bytes())[..8]);
    assert!(names[0].starts_with(&format!("Ellmgate-MAK-{digest}-")));
    assert_eq!(
        Some(attestation["makThumbprint"].clone()),
        mock.seen
            .lock()
            .expect("seen")
            .mak_thumbprint
            .clone()
            .map(Value::from)
    );
    assert!(env.json(MACHINE_USER_KEYS_FILE).is_some());
}

#[tokio::test]
async fn require_mak_with_a_refused_key_leaves_nothing_behind() {
    let mock = test_console::start(Mode::RejectsMak).await;
    let env = FakeEnv::new(&mock.url);
    let options = EnrollOptions {
        require_mak: true,
        ..EnrollOptions::default()
    };
    let error = enroll_machine(&env, token_path(), options)
        .await
        .expect_err("refused");
    assert_eq!(error, MachineError::Refused);
    assert_eq!(error.exit_code(), 5);
    assert!(env.stored_record().is_none());
    assert!(env.mak.names().is_empty());
    assert_eq!(mock.seen.lock().expect("seen").enroll_bodies.len(), 1);
    let unsupported = without_mak(&mock.url);
    assert_eq!(
        enroll_machine(&unsupported, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(10)
    );
}

#[tokio::test]
async fn require_tpm_without_a_tpm_exits_11_before_the_token_is_consumed() {
    let mock = test_console::start(Mode::Accept).await;
    let mut env = FakeEnv::new(&mock.url);
    env.mak.tpm = false;
    let options = EnrollOptions {
        require_tpm: true,
        ..EnrollOptions::default()
    };
    assert_eq!(
        enroll_machine(&env, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(11)
    );
    assert!(!env.taken());
    assert!(env.mak.names().is_empty());
    let software = FakeEnv {
        mak: {
            let mut mak = FakeMakProvider::new();
            mak.tpm = false;
            mak
        },
        ..FakeEnv::new(&mock.url)
    };
    let status = enroll_machine(&software, token_path(), EnrollOptions::default())
        .await
        .expect("software MAK");
    assert_eq!(status["attestation"], "software");
    assert_eq!(
        software.json(MACHINE_ATTESTATION_FILE).expect("doc")["provider"],
        "software"
    );
    let unsupported = without_mak(&mock.url);
    assert_eq!(
        enroll_machine(&unsupported, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(11)
    );
}

#[tokio::test]
async fn a_mak_whose_access_rules_do_not_read_back_is_a_machine_trust_failure() {
    let mock = test_console::start(Mode::Accept).await;
    let mut env = FakeEnv::new(&mock.url);
    env.mak.create_failure = Some(MakFailure::AccessMismatch);
    assert_eq!(
        enroll_machine(&env, token_path(), EnrollOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(8)
    );
    assert!(!env.taken());
    let mut flaky = FakeEnv::new(&mock.url);
    flaky.mak.create_failure = Some(MakFailure::Unavailable);
    let status = enroll_machine(&flaky, token_path(), EnrollOptions::default())
        .await
        .expect("asserted enrolment");
    assert_eq!(status["attestation"], "none");
    let mut strict = FakeEnv::new(&mock.url);
    strict.mak.create_failure = Some(MakFailure::Unavailable);
    assert_eq!(
        enroll_machine(
            &strict,
            token_path(),
            EnrollOptions {
                require_mak: true,
                ..EnrollOptions::default()
            }
        )
        .await
        .err(),
        Some(MachineError::MakRequired)
    );
}

#[tokio::test]
async fn a_refused_enrolment_deletes_the_mak_it_created() {
    let mock = test_console::start(Mode::Refuse).await;
    let env = FakeEnv::new(&mock.url);
    assert_eq!(
        enroll_machine(&env, token_path(), EnrollOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(5)
    );
    assert!(env.mak.names().is_empty());
    let rejected = FakeEnv {
        token_rejected: true,
        ..FakeEnv::new(&mock.url)
    };
    assert_eq!(
        enroll_machine(&rejected, token_path(), EnrollOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(4)
    );
    assert!(rejected.mak.names().is_empty());
}

#[tokio::test]
async fn every_machine_failure_maps_to_its_documented_exit_code() {
    let mock = test_console::start(Mode::Accept).await;
    let options = EnrollOptions::default();
    let not_elevated = FakeEnv {
        elevated: false,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&not_elevated, token_path(), options)
            .await
            .map(|_| ())
            .map_err(MachineError::exit_code),
        Err(77)
    );
    assert!(!not_elevated.taken());
    let no_policy = FakeEnv {
        policy: None,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&no_policy, token_path(), options)
            .await
            .err(),
        Some(MachineError::NoPolicy)
    );
    let mut no_expected = without_mak(&mock.url);
    if let Some(policy) = no_expected.policy.as_mut() {
        policy.expected_deployment_id = None;
    }
    assert_eq!(
        enroll_machine(&no_expected, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(3)
    );
    let mut unpinned = without_mak(&mock.url);
    if let Some(policy) = unpinned.policy.as_mut() {
        policy.pinned_keys.clear();
    }
    assert_eq!(
        enroll_machine(&unpinned, token_path(), options).await.err(),
        Some(MachineError::MissingPinnedKeys)
    );
    assert_eq!(MachineError::MissingPinnedKeys.exit_code(), 3);
    assert!(!unpinned.taken());
    let rejected = FakeEnv {
        token_rejected: true,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&rejected, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(4)
    );
    let two_lines = FakeEnv {
        token: Mutex::new(Some(format!("{TOKEN}\nextra").into_bytes())),
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&two_lines, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(4)
    );
    let mut other_deployment = without_mak(&mock.url);
    if let Some(policy) = other_deployment.policy.as_mut() {
        policy.expected_deployment_id = Some(String::from("22222222-2222-4222-8222-222222222222"));
    }
    assert_eq!(
        enroll_machine(&other_deployment, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(7)
    );
    assert!(other_deployment.stored_record().is_none());
    let unwritable = FakeEnv {
        write_fails: true,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&unwritable, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(8)
    );
    let untrusted_record = FakeEnv {
        record_rejected: true,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        enroll_machine(&untrusted_record, token_path(), options)
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(8)
    );
    assert!(untrusted_record.taken());
    for (mode, code) in [
        (Mode::Refuse, 5),
        (Mode::RateLimited, 6),
        (Mode::ForgedProof, 5),
    ] {
        if let Ok(mut current) = mock.mode.lock() {
            *current = mode;
        }
        assert_eq!(
            enroll_machine(&without_mak(&mock.url), token_path(), options)
                .await
                .map_err(MachineError::exit_code)
                .err(),
            Some(code),
            "{mode:?}"
        );
    }
}

#[tokio::test]
async fn machine_unenrolment_removes_the_record_mak_and_documents() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    assert_eq!(
        unenroll_machine(&env).await,
        Ok(MachineUnenrolled {
            removed: false,
            console_notified: true
        })
    );
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    assert_eq!(machine_status(&env)["state"], "enrolled");
    assert_eq!(env.mak.names().len(), 1);
    assert_eq!(
        unenroll_machine(&env).await,
        Ok(MachineUnenrolled {
            removed: true,
            console_notified: true
        })
    );
    assert!(env.stored_record().is_none());
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
    assert!(env.document(MACHINE_USER_KEYS_FILE).is_none());
    assert!(env.mak.names().is_empty());
    assert!(
        env.load_device_key(&AdminConsole::parse(&mock.url).expect("console"))
            .is_none()
    );
    assert_eq!(machine_status(&env)["state"], "unenrolled");
    assert_eq!(
        mock.seen.lock().expect("seen").unenroll_proofs,
        vec![(String::from(ENROLLMENT), true)]
    );

    let offline = without_mak(&mock.url);
    enroll_machine(&offline, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    drop(mock);
    assert_eq!(
        unenroll_machine(&offline).await,
        Ok(MachineUnenrolled {
            removed: true,
            console_notified: false
        })
    );
    let stuck = FakeEnv {
        remove_fails: true,
        ..without_mak("https://console.example.com")
    };
    stuck.put(MACHINE_RECORD_FILE, b"{}".to_vec());
    assert_eq!(
        unenroll_machine(&stuck)
            .await
            .map_err(MachineError::exit_code),
        Err(9)
    );
    let not_elevated = FakeEnv {
        elevated: false,
        ..without_mak("https://console.example.com")
    };
    assert_eq!(
        unenroll_machine(&not_elevated)
            .await
            .map_err(MachineError::exit_code),
        Err(77)
    );
}

#[test]
fn machine_status_without_policy_or_record_is_unenrolled() {
    let env = FakeEnv {
        policy: None,
        ..FakeEnv::new("https://console.example.com")
    };
    assert_eq!(machine_status(&env)["state"], "unenrolled");
    for (error, code) in [
        (MachineError::NoPolicy, 3),
        (MachineError::TokenFile, 4),
        (MachineError::Refused, 5),
        (MachineError::MakRequired, 5),
        (MachineError::MakAlreadyRegistered, 5),
        (MachineError::Unavailable, 6),
        (MachineError::Mismatch, 7),
        (MachineError::MachineTrust, 8),
        (MachineError::RemoveFailed, 9),
        (MachineError::AttestUnsupported, 10),
        (MachineError::TpmRequired, 11),
        (MachineError::NoDeviceKey, 12),
        (MachineError::NotEnrolled, 12),
        (MachineError::AttestationIncomplete, 13),
        (MachineError::AttestationPending, 14),
        (MachineError::NotElevated, 77),
    ] {
        assert!(!error.message().contains("egt_"));
        assert_eq!(error.exit_code(), code, "{error:?}");
    }
}

use crate::enrollment::machine_docs::{MACHINE_ATTESTATION_FILE, MACHINE_USER_KEYS_FILE};
use crate::enrollment::mak_keys::MakFailure;
use sha2::Digest;

#[tokio::test]
async fn an_accepted_mak_that_cannot_be_recorded_is_deleted_and_reported_as_incomplete() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv {
        write_fails_for: Some(MACHINE_ATTESTATION_FILE),
        ..FakeEnv::new(&mock.url)
    };
    let error = enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect_err("attestation not recorded");
    assert_eq!(error, MachineError::AttestationIncomplete);
    assert_eq!(error.exit_code(), 13);
    assert!(error.message().contains("--replace"));
    assert!(
        env.mak.names().is_empty(),
        "the accepted MAK is not orphaned"
    );
    assert!(
        env.stored_record().is_some(),
        "the enrolment itself is kept"
    );
    assert!(env.json(MACHINE_USER_KEYS_FILE).is_some());
}

#[tokio::test]
async fn an_accepted_mak_is_deleted_when_the_machine_record_cannot_be_written() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv {
        write_fails_for: Some(MACHINE_RECORD_FILE),
        ..FakeEnv::new(&mock.url)
    };
    let error = enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect_err("record not written");
    assert_eq!(error, MachineError::MachineTrust);
    assert!(
        env.mak.names().is_empty(),
        "the accepted MAK is not orphaned"
    );
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
}

#[tokio::test]
async fn a_version_2_refusal_that_is_not_invalid_request_does_not_fall_back_to_version_1() {
    let mock = test_console::start(Mode::RejectsMak).await;
    let env = FakeEnv::new(&mock.url);
    let error = enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect_err("refused");
    assert_eq!(error, MachineError::Refused);
    assert!(env.mak.names().is_empty(), "the refused MAK is deleted");
    assert!(env.stored_record().is_none());
    let versions: Vec<Value> = mock
        .seen
        .lock()
        .expect("seen")
        .enroll_bodies
        .iter()
        .map(|body| body["v"].clone())
        .collect();
    assert_eq!(versions, vec![Value::from(2)]);
}

#[tokio::test]
async fn a_replaced_machine_enrolment_is_told_to_its_console_and_its_key_forgotten() {
    use crate::enrollment::machine_enroll::{previous_machine_enrolment, retire_previous};
    let mock = test_console::start(Mode::Accept).await;
    let env = without_mak(&mock.url);
    assert!(previous_machine_enrolment(&env).is_none());
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    let previous = previous_machine_enrolment(&env).expect("previous enrolment");
    let http = crate::enrollment::client::http_client().expect("client");
    let other = AdminConsole::parse("https://replacement.example.com").expect("console");
    retire_previous(&env, &http, previous, &other).await;
    assert_eq!(
        mock.seen.lock().expect("seen").unenroll_proofs,
        vec![(String::from(ENROLLMENT), true)]
    );
    assert!(
        env.load_device_key(&AdminConsole::parse(&mock.url).expect("console"))
            .is_none(),
        "the old console's device key is forgotten"
    );
    assert!(
        env.stored_record().is_some(),
        "retiring the old key leaves the machine record in place"
    );
}
