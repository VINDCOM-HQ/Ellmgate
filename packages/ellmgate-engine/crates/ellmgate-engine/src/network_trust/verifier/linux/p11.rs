use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use chrono::NaiveDateTime;
use cryptoki::context::{CInitializeArgs, CInitializeFlags, Pkcs11};
use cryptoki::object::{Attribute, AttributeType, ObjectClass, ObjectHandle};
use cryptoki::session::Session;
use ellmgate_local_storage::machine_trust::verify_protected_executable;
use rustls::pki_types::CertificateDer;
use rustls::{Error, OtherError};
use sha2::{Digest, Sha256};
use x509_parser::der_parser::der::parse_der_integer;

use super::{Distrust, certificate_error, issuer_serial, public_key_id};

const RHEL_TRUST_MODULE: &str = "/usr/lib64/pkcs11/p11-kit-trust.so";
const X_DISTRUSTED: AttributeType = AttributeType::VendorDefined(0xd844_4764);
const NSS_TRUST_SERVER_AUTH: AttributeType = AttributeType::VendorDefined(0xce53_6358);
const NSS_SERVER_DISTRUST_AFTER: AttributeType = AttributeType::VendorDefined(0xce53_4373);
const NSS_NOT_TRUSTED: libc::c_ulong = 0xce53_435a;

static POLICY_READ: Mutex<()> = Mutex::new(());

struct InitializedModule(Option<Pkcs11>);

impl InitializedModule {
    fn finish(&mut self) -> Result<(), Error> {
        if let Some(context) = self.0.take() {
            context.finalize().map_err(provider_error)?;
        }
        Ok(())
    }
}

impl Drop for InitializedModule {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

pub(super) fn distrust(bundle: &[CertificateDer<'static>]) -> Result<Distrust, Error> {
    let _read = POLICY_READ
        .lock()
        .map_err(|_| invalid_policy("Linux PKCS #11 trust policy lock is unavailable"))?;
    let module = Path::new(RHEL_TRUST_MODULE);
    verify_protected_executable(module).map_err(|error| Error::General(error.to_string()))?;
    let context = Pkcs11::new(module).map_err(provider_error)?;
    context
        .initialize(CInitializeArgs::new(CInitializeFlags::OS_LOCKING_OK))
        .map_err(provider_error)?;
    let mut module = InitializedModule(Some(context));
    let context = module
        .0
        .as_ref()
        .ok_or_else(|| invalid_policy("Linux PKCS #11 trust initialization failed"))?;
    let slots = context.get_slots_with_token().map_err(provider_error)?;
    if slots.is_empty() {
        return Err(invalid_policy("Linux PKCS #11 trust has no system tokens"));
    }
    let tls_keys = bundle
        .iter()
        .map(|der| public_key_id(der).map_err(certificate_error))
        .collect::<Result<HashSet<_>, _>>()?;
    let mut policy = Distrust::default();
    let mut live_anchors = HashSet::new();
    for slot in slots {
        let session = context.open_ro_session(slot).map_err(provider_error)?;
        let blocked = [
            Attribute::VendorDefined((X_DISTRUSTED, vec![1])),
            Attribute::VendorDefined((
                NSS_TRUST_SERVER_AUTH,
                NSS_NOT_TRUSTED.to_ne_bytes().to_vec(),
            )),
        ];
        for filter in blocked {
            for object in session.find_objects(&[filter]).map_err(provider_error)? {
                read_blocked(&session, object, &mut policy)?;
            }
        }
        let trusted = [
            Attribute::Class(ObjectClass::CERTIFICATE),
            Attribute::Trusted(true),
        ];
        for object in session.find_objects(&trusted).map_err(provider_error)? {
            read_anchor(&session, object, &tls_keys, &mut live_anchors, &mut policy)?;
        }
    }
    policy.live_anchors = Some(live_anchors);
    module.finish()?;
    Ok(policy)
}

fn read_blocked(
    session: &Session,
    object: ObjectHandle,
    policy: &mut Distrust,
) -> Result<(), Error> {
    let mut issuer = None;
    let mut serial = None;
    let mut der = None;
    for value in session
        .get_attributes(
            object,
            &[
                AttributeType::Issuer,
                AttributeType::SerialNumber,
                AttributeType::Value,
            ],
        )
        .map_err(provider_error)?
    {
        match value {
            Attribute::Issuer(value) if !value.is_empty() => issuer = Some(value),
            Attribute::SerialNumber(value) if !value.is_empty() => serial = Some(value),
            Attribute::Value(value) if !value.is_empty() => der = Some(value),
            _ => {}
        }
    }
    if let Some(der) = &der {
        policy
            .public_keys
            .insert(public_key_id(der).map_err(certificate_error)?);
    }
    match (issuer, serial) {
        (Some(issuer), Some(serial)) => {
            let (remaining, serial) = parse_der_integer(&serial).map_err(|_| {
                invalid_policy("Linux PKCS #11 trust has an invalid blocked serial number")
            })?;
            if !remaining.is_empty() {
                return Err(invalid_policy(
                    "Linux PKCS #11 trust has an invalid blocked serial number",
                ));
            }
            let serial = serial.as_slice().map_err(|_| {
                invalid_policy("Linux PKCS #11 trust has an invalid blocked serial number")
            })?;
            policy.issuer_serials.insert(issuer_serial(&issuer, serial));
        }
        _ if der.is_none() => {
            return Err(invalid_policy(
                "Linux PKCS #11 distrust has no certificate identity",
            ));
        }
        _ => {}
    }
    Ok(())
}

fn read_anchor(
    session: &Session,
    object: ObjectHandle,
    tls_keys: &HashSet<[u8; 32]>,
    live_anchors: &mut HashSet<[u8; 32]>,
    policy: &mut Distrust,
) -> Result<(), Error> {
    let mut der = None;
    let mut cutoff = None;
    for value in session
        .get_attributes(object, &[AttributeType::Value, NSS_SERVER_DISTRUST_AFTER])
        .map_err(provider_error)?
    {
        match value {
            Attribute::Value(value) if !value.is_empty() => der = Some(value),
            Attribute::VendorDefined((NSS_SERVER_DISTRUST_AFTER, value))
                if !value.is_empty() && value != [0] =>
            {
                cutoff = Some(distrust_date(&value)?);
            }
            _ => {}
        }
    }
    let der = der.ok_or_else(|| {
        invalid_policy("Linux PKCS #11 trust has an anchor without a certificate")
    })?;
    let key = public_key_id(&der).map_err(certificate_error)?;
    live_anchors.insert(Sha256::digest(&der).into());
    if !tls_keys.contains(&key) {
        policy.public_keys.insert(key);
    }
    if let Some(cutoff) = cutoff {
        policy
            .issuance_cutoffs
            .entry(key)
            .and_modify(|existing| *existing = (*existing).min(cutoff))
            .or_insert(cutoff);
    }
    Ok(())
}

fn distrust_date(value: &[u8]) -> Result<i64, Error> {
    let value = std::str::from_utf8(value)
        .map_err(|_| invalid_policy("Linux PKCS #11 trust has an invalid TLS distrust date"))?;
    let date = match value.len() {
        13 if value.as_bytes()[0].is_ascii_digit() => {
            let century = if value.as_bytes()[0] < b'5' {
                "20"
            } else {
                "19"
            };
            format!("{century}{value}")
        }
        15 => value.to_owned(),
        _ => {
            return Err(invalid_policy(
                "Linux PKCS #11 trust has an invalid TLS distrust date",
            ));
        }
    };
    NaiveDateTime::parse_from_str(&date, "%Y%m%d%H%M%SZ")
        .map(|date| date.and_utc().timestamp())
        .map_err(|_| invalid_policy("Linux PKCS #11 trust has an invalid TLS distrust date"))
}

fn provider_error(error: cryptoki::error::Error) -> Error {
    Error::Other(OtherError(Arc::new(error)))
}

fn invalid_policy(message: &str) -> Error {
    Error::General(message.into())
}
