use anyhow::{Context, Result, bail};
use core_foundation_sys::base::{CFGetTypeID, CFRelease, CFTypeRef, kCFAllocatorDefault};
use core_foundation_sys::number::{
    CFBooleanGetTypeID, CFBooleanGetValue, CFBooleanRef, CFNumberGetTypeID, CFNumberGetValue,
    CFNumberRef, kCFNumberSInt64Type,
};
use core_foundation_sys::preferences::{CFPreferencesAppValueIsForced, CFPreferencesCopyAppValue};
use core_foundation_sys::string::{
    CFStringCreateWithBytes, CFStringGetCString, CFStringGetLength,
    CFStringGetMaximumSizeForEncoding, CFStringGetTypeID, CFStringRef, kCFStringEncodingUTF8,
};

use super::{PolicyValue, PolicyValues};

const MAX_PREFERENCE_BYTES: isize = 16 * 1024;

struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cf_string(value: &str) -> Result<Owned> {
    let length = isize::try_from(value.len()).context("a preference name is too long")?;
    let created = unsafe {
        CFStringCreateWithBytes(
            kCFAllocatorDefault,
            value.as_ptr(),
            length,
            kCFStringEncodingUTF8,
            0,
        )
    };
    if created.is_null() {
        bail!("could not encode a preference name");
    }
    Ok(Owned(created.cast()))
}

fn string_value(value: CFStringRef) -> Result<String> {
    let length = unsafe { CFStringGetLength(value) };
    let capacity = unsafe { CFStringGetMaximumSizeForEncoding(length, kCFStringEncodingUTF8) }
        .saturating_add(1);
    if !(1..=MAX_PREFERENCE_BYTES).contains(&capacity) {
        bail!("a managed preference value is too large");
    }
    let mut buffer = vec![0u8; capacity.unsigned_abs()];
    if unsafe {
        CFStringGetCString(
            value,
            buffer.as_mut_ptr().cast(),
            capacity,
            kCFStringEncodingUTF8,
        )
    } == 0
    {
        bail!("a managed preference value is not valid text");
    }
    let end = buffer
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(buffer.len());
    buffer.truncate(end);
    String::from_utf8(buffer).context("a managed preference value is not valid text")
}

fn policy_value(value: CFTypeRef) -> Result<PolicyValue> {
    let kind = unsafe { CFGetTypeID(value) };
    if kind == unsafe { CFStringGetTypeID() } {
        return string_value(value.cast()).map(PolicyValue::Text);
    }
    if kind == unsafe { CFBooleanGetTypeID() } {
        let flag = unsafe { CFBooleanGetValue(value as CFBooleanRef) };
        return Ok(PolicyValue::Number(u32::from(flag)));
    }
    if kind == unsafe { CFNumberGetTypeID() } {
        let mut number = 0i64;
        if !unsafe {
            CFNumberGetValue(
                value as CFNumberRef,
                kCFNumberSInt64Type,
                std::ptr::addr_of_mut!(number).cast(),
            )
        } {
            bail!("a managed preference number is out of range");
        }
        return u32::try_from(number)
            .map(PolicyValue::Number)
            .context("a managed preference number is out of range");
    }
    bail!("a managed preference value has an unsupported type")
}

pub(super) fn read_forced(application_id: &str, names: &[&str]) -> Result<Option<PolicyValues>> {
    let application = cf_string(application_id)?;
    let mut values = PolicyValues::new();
    for name in names {
        let key = cf_string(name)?;
        if unsafe { CFPreferencesAppValueIsForced(key.0.cast(), application.0.cast()) } == 0 {
            continue;
        }
        let value = Owned(unsafe { CFPreferencesCopyAppValue(key.0.cast(), application.0.cast()) });
        if value.0.is_null() {
            continue;
        }
        values.insert((*name).to_string(), policy_value(value.0)?);
    }
    Ok((!values.is_empty()).then_some(values))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_application_without_managed_preferences_has_no_forced_policy() {
        assert_eq!(
            read_forced("com.ellmgate.machine-trust-test.absent", &["ConsoleUrl"])
                .expect("readable"),
            None
        );
    }

    #[test]
    fn a_preference_the_user_set_is_not_forced_and_is_ignored() {
        let application = cf_string("com.ellmgate.machine-trust-test.user").expect("app");
        let key = cf_string("ConsoleUrl").expect("key");
        let value = cf_string("https://user-chosen.example").expect("value");
        unsafe {
            core_foundation_sys::preferences::CFPreferencesSetAppValue(
                key.0.cast(),
                value.0,
                application.0.cast(),
            );
        }
        let read = read_forced("com.ellmgate.machine-trust-test.user", &["ConsoleUrl"]);
        unsafe {
            core_foundation_sys::preferences::CFPreferencesSetAppValue(
                key.0.cast(),
                std::ptr::null(),
                application.0.cast(),
            );
        }
        assert_eq!(read.expect("readable"), None);
    }
}
