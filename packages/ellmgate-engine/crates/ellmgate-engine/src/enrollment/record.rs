use ellmgate_local_storage::SecureStore;

use super::acl::{self, MACHINE_RECORD_FILE};
use super::console::AdminConsole;
use super::console_scoped::console_key;
use super::schema::record::EnrollmentRecordV2;
use super::schema::wire::EnrollmentSource;
use crate::config_signature::{PublicKey, derive_kid};

pub(crate) const USER_RECORD_NAMESPACE: &str = "enrollment-record-v2";
const MAX_FUTURE_SKEW_SECONDS: u64 = 24 * 60 * 60;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RecordSource {
    Machine,
    User,
}

impl RecordSource {
    fn expected(self) -> EnrollmentSource {
        match self {
            Self::Machine => EnrollmentSource::Mdm,
            Self::User => EnrollmentSource::User,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Machine => "machine",
            Self::User => "user",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct VerifiedRecord {
    pub(crate) enrollment_id: String,
    pub(crate) deployment_id: String,
    pub(crate) key: PublicKey,
    pub(crate) enrolled_at: u64,
    pub(crate) source: RecordSource,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) enum MachineRecord {
    #[default]
    Absent,
    Verified(VerifiedRecord),
    Rejected,
}

impl MachineRecord {
    pub(crate) fn verified(&self) -> Option<VerifiedRecord> {
        match self {
            Self::Verified(record) => Some(record.clone()),
            Self::Absent | Self::Rejected => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RecordRejection {
    Malformed,
    OtherConsole,
    WrongSource,
    KeyMismatch,
    FutureDated,
}

impl RecordRejection {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::OtherConsole => "other_console",
            Self::WrongSource => "wrong_source",
            Self::KeyMismatch => "key_mismatch",
            Self::FutureDated => "future_dated",
        }
    }
}

fn unix_seconds(timestamp: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(timestamp)
        .ok()
        .and_then(|parsed| u64::try_from(parsed.timestamp()).ok())
}

fn verify_record(
    record: EnrollmentRecordV2,
    console: &AdminConsole,
    source: RecordSource,
    now_seconds: u64,
) -> Result<VerifiedRecord, RecordRejection> {
    if record.console_url.as_ref() != console.url() {
        return Err(RecordRejection::OtherConsole);
    }
    if record.source != source.expected() {
        return Err(RecordRejection::WrongSource);
    }
    let key = PublicKey {
        kid: record.signing_key.kid.as_ref().to_string(),
        public_key: record.signing_key.public_key.as_ref().to_string(),
    };
    if derive_kid(&key.public_key).as_deref() != Some(key.kid.as_str()) {
        return Err(RecordRejection::KeyMismatch);
    }
    let enrolled_at =
        unix_seconds(record.enrolled_at.as_ref()).ok_or(RecordRejection::Malformed)?;
    if enrolled_at > now_seconds.saturating_add(MAX_FUTURE_SKEW_SECONDS) {
        return Err(RecordRejection::FutureDated);
    }
    Ok(VerifiedRecord {
        enrollment_id: record.enrollment_id.as_ref().to_string(),
        deployment_id: record.deployment_id.as_ref().to_string(),
        key,
        enrolled_at,
        source,
    })
}

pub(crate) fn parse_record(
    bytes: &[u8],
    console: &AdminConsole,
    source: RecordSource,
    now_seconds: u64,
) -> Result<VerifiedRecord, RecordRejection> {
    let record: EnrollmentRecordV2 =
        serde_json::from_slice(bytes).map_err(|_| RecordRejection::Malformed)?;
    verify_record(record, console, source, now_seconds)
}

fn log_record_rejection(source: RecordSource, rejection: RecordRejection) {
    if acl::first_report(format!("record:{}:{}", source.as_str(), rejection.as_str())) {
        tracing::warn!(
            event = "enrollment_record",
            outcome = "rejected",
            source = source.as_str(),
            reason = rejection.as_str(),
            "an enrolment record was ignored"
        );
    }
}

fn machine_record_from(
    read: Result<Option<Vec<u8>>, acl::Rejected>,
    console: &AdminConsole,
    now: u64,
) -> MachineRecord {
    let bytes = match read {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return MachineRecord::Absent,
        Err(rejected) => {
            acl::log_rejection("enrollment_record", &rejected);
            return MachineRecord::Rejected;
        }
    };
    match parse_record(&bytes, console, RecordSource::Machine, now) {
        Ok(record) => MachineRecord::Verified(record),
        Err(rejection) => {
            log_record_rejection(RecordSource::Machine, rejection);
            MachineRecord::Rejected
        }
    }
}

pub(crate) fn load_machine_record(console: &AdminConsole, now: u64) -> MachineRecord {
    machine_record_from(
        acl::read_machine_document(MACHINE_RECORD_FILE),
        console,
        now,
    )
}

pub(crate) fn load_user_record(
    store: &SecureStore,
    console: &AdminConsole,
    now: u64,
) -> anyhow::Result<Option<VerifiedRecord>> {
    let Some(record) =
        store.read_json::<EnrollmentRecordV2>(&[USER_RECORD_NAMESPACE, &console_key(console)])?
    else {
        return Ok(None);
    };
    Ok(verify_record(record, console, RecordSource::User, now)
        .inspect_err(|rejection| log_record_rejection(RecordSource::User, *rejection))
        .ok())
}

pub(crate) fn newest(
    machine: Option<VerifiedRecord>,
    user: Option<VerifiedRecord>,
) -> Option<VerifiedRecord> {
    match (machine, user) {
        (Some(machine), Some(user)) if user.enrolled_at > machine.enrolled_at => Some(user),
        (Some(machine), _) => Some(machine),
        (None, user) => user,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const NOW: u64 = 1_800_000_000;

    fn console() -> AdminConsole {
        AdminConsole::parse("https://console.example.com").expect("console")
    }

    fn signing_key() -> Value {
        let public_key = "A".repeat(43);
        let kid = derive_kid(&public_key).expect("kid");
        json!({ "kid": kid, "publicKey": public_key })
    }

    fn document(source: &str) -> Value {
        json!({
            "v": 2,
            "enrollmentId": "44444444-4444-4444-8444-444444444444",
            "deploymentId": "11111111-1111-4111-8111-111111111111",
            "consoleUrl": "https://console.example.com",
            "signingKey": signing_key(),
            "enrolledAt": "2026-10-16T14:00:00Z",
            "source": source,
            "serverProof": "B".repeat(43),
        })
    }

    fn parse(value: &Value, source: RecordSource) -> Result<VerifiedRecord, RecordRejection> {
        parse_record(value.to_string().as_bytes(), &console(), source, NOW)
    }

    #[test]
    fn a_machine_record_for_this_console_is_verified() {
        let record = parse(&document("mdm"), RecordSource::Machine).expect("verified");
        assert_eq!(record.enrollment_id, "44444444-4444-4444-8444-444444444444");
        assert_eq!(record.deployment_id, "11111111-1111-4111-8111-111111111111");
        assert_eq!(record.enrolled_at, 1_792_159_200);
        assert_eq!(record.source, RecordSource::Machine);
    }

    #[test]
    fn records_for_another_console_source_or_key_are_rejected() {
        let mut other = document("mdm");
        other["consoleUrl"] = json!("https://other.example.com");
        assert_eq!(
            parse(&other, RecordSource::Machine),
            Err(RecordRejection::OtherConsole)
        );
        assert_eq!(
            parse(&document("user"), RecordSource::Machine),
            Err(RecordRejection::WrongSource)
        );
        assert_eq!(
            parse(&document("mdm"), RecordSource::User),
            Err(RecordRejection::WrongSource)
        );
        let mut mismatched = document("mdm");
        mismatched["signingKey"]["kid"] = json!("k1_AAAAAAAAAAAAAAAA");
        assert_eq!(
            parse(&mismatched, RecordSource::Machine),
            Err(RecordRejection::KeyMismatch)
        );
        let mut future = document("mdm");
        future["enrolledAt"] = json!("2099-01-01T00:00:00Z");
        assert_eq!(
            parse(&future, RecordSource::Machine),
            Err(RecordRejection::FutureDated)
        );
        let mut extra = document("mdm");
        extra["token"] = json!("egt_abc.def");
        assert_eq!(
            parse(&extra, RecordSource::Machine),
            Err(RecordRejection::Malformed)
        );
        assert_eq!(
            parse_record(b"{not json", &console(), RecordSource::Machine, NOW),
            Err(RecordRejection::Malformed)
        );
    }

    #[test]
    fn user_records_come_only_from_the_engine_store() {
        let store = crate::test_store::thread_store("record-user", "record-test", [0x21; 32])
            .expect("store");
        assert_eq!(
            load_user_record(&store, &console(), NOW).expect("load"),
            None
        );
        store
            .write_json(
                &[USER_RECORD_NAMESPACE, &console_key(&console())],
                &document("user"),
            )
            .expect("seed");
        let record = load_user_record(&store, &console(), NOW)
            .expect("load")
            .expect("record");
        assert_eq!(record.source, RecordSource::User);
        store
            .write_json(
                &[USER_RECORD_NAMESPACE, &console_key(&console())],
                &document("mdm"),
            )
            .expect("seed");
        assert_eq!(
            load_user_record(&store, &console(), NOW).expect("load"),
            None
        );
    }

    #[test]
    fn a_machine_record_that_is_present_but_rejected_is_never_treated_as_absent() {
        assert_eq!(
            machine_record_from(Ok(None), &console(), NOW),
            MachineRecord::Absent
        );
        assert_eq!(
            machine_record_from(
                Err(acl::Rejected::from_reason("owner is not an administrator")),
                &console(),
                NOW
            ),
            MachineRecord::Rejected
        );
        assert_eq!(
            machine_record_from(Ok(Some(b"{not json".to_vec())), &console(), NOW),
            MachineRecord::Rejected
        );
        let mut other = document("mdm");
        other["consoleUrl"] = json!("https://other.example.com");
        assert_eq!(
            machine_record_from(Ok(Some(other.to_string().into_bytes())), &console(), NOW),
            MachineRecord::Rejected
        );
        let verified = machine_record_from(
            Ok(Some(document("mdm").to_string().into_bytes())),
            &console(),
            NOW,
        );
        assert_eq!(
            verified.verified().map(|record| record.enrollment_id),
            Some(String::from("44444444-4444-4444-8444-444444444444"))
        );
        assert_eq!(MachineRecord::Rejected.verified(), None);
    }

    #[test]
    fn the_newest_record_wins_and_a_tie_prefers_the_machine_record() {
        let machine = parse(&document("mdm"), RecordSource::Machine).expect("machine");
        let user = parse(&document("user"), RecordSource::User).expect("user");
        assert_eq!(
            newest(Some(machine.clone()), Some(user.clone())),
            Some(machine.clone())
        );
        let later = VerifiedRecord {
            enrolled_at: machine.enrolled_at + 1,
            ..user
        };
        assert_eq!(
            newest(Some(machine.clone()), Some(later.clone())),
            Some(later.clone())
        );
        assert_eq!(newest(None, Some(later.clone())), Some(later));
        assert_eq!(newest(Some(machine.clone()), None), Some(machine));
        assert_eq!(newest(None, None), None);
    }
}
