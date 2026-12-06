use anyhow::{Context, Result};
use windows::core::HSTRING;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_LOCAL_MACHINE, CRYPTPROTECT_UI_FORBIDDEN,
    CRYPT_INTEGER_BLOB,
};

struct WipedLocalBlob(CRYPT_INTEGER_BLOB);

impl WipedLocalBlob {
    fn bytes_mut(&mut self) -> &mut [u8] {
        if self.0.pbData.is_null() {
            return &mut [];
        }
        unsafe { std::slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize) }
    }
}

impl Drop for WipedLocalBlob {
    fn drop(&mut self) {
        self.bytes_mut().fill(0);
        if !self.0.pbData.is_null() {
            let _ = unsafe { LocalFree(HLOCAL(self.0.pbData.cast())) };
        }
    }
}

fn input_blob(data: &[u8]) -> Result<CRYPT_INTEGER_BLOB> {
    Ok(CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).context("data is too large for DPAPI")?,
        pbData: data.as_ptr().cast_mut(),
    })
}

pub fn protect_for_machine(plain: &[u8], description: &str) -> Result<Vec<u8>> {
    let input = input_blob(plain)?;
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            &HSTRING::from(description),
            None,
            None,
            None,
            CRYPTPROTECT_LOCAL_MACHINE | CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    }
    .context("CryptProtectData failed")?;
    let mut owned = WipedLocalBlob(output);
    Ok(owned.bytes_mut().to_vec())
}

pub fn unprotect<R>(protected: &[u8], read: impl FnOnce(&[u8]) -> R) -> Result<R> {
    let input = input_blob(protected)?;
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    }
    .context("CryptUnprotectData failed")?;
    let mut owned = WipedLocalBlob(output);
    Ok(read(owned.bytes_mut()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protected_bytes_round_trip_and_differ_from_the_plain_text() {
        let plain = b"synthetic sandbox credential";
        let protected = protect_for_machine(plain, "Ellmgate sandbox test").unwrap();
        assert_ne!(protected.as_slice(), plain.as_slice());
        let recovered = unprotect(&protected, <[u8]>::to_vec).unwrap();
        assert_eq!(recovered, plain);
    }

    #[test]
    fn tampered_protected_bytes_are_refused() {
        let mut protected = protect_for_machine(b"value", "Ellmgate sandbox test").unwrap();
        let last = protected.len() - 1;
        protected[last] ^= 0xff;
        assert!(unprotect(&protected, <[u8]>::to_vec).is_err());
    }
}
