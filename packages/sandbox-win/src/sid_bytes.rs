use anyhow::{bail, Context, Result};

const SID_REVISION: u8 = 1;
const SID_HEADER_BYTES: usize = 8;
const SUB_AUTHORITY_BYTES: usize = 4;
const MAX_SUB_AUTHORITIES: u8 = 15;

pub fn sid_length(bytes: &[u8]) -> Option<usize> {
    let (&revision, rest) = bytes.split_first()?;
    let &count = rest.first()?;
    if revision != SID_REVISION || count > MAX_SUB_AUTHORITIES {
        return None;
    }
    let length = SID_HEADER_BYTES + usize::from(count) * SUB_AUTHORITY_BYTES;
    (bytes.len() >= length).then_some(length)
}

pub fn sid_in_buffer(buffer: &[u8], sid: *const core::ffi::c_void) -> Result<Vec<u8>> {
    let offset = (sid as usize)
        .checked_sub(buffer.as_ptr() as usize)
        .filter(|offset| *offset < buffer.len())
        .context("a SID lies outside the buffer that holds it")?;
    let tail = &buffer[offset..];
    let Some(length) = sid_length(tail) else {
        bail!("a SID in the buffer is malformed or truncated");
    };
    Ok(tail[..length].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world_sid() -> Vec<u8> {
        vec![1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]
    }

    #[test]
    fn a_well_formed_sid_reports_its_length_and_ignores_trailing_bytes() {
        assert_eq!(sid_length(&world_sid()), Some(12));
        let padded: Vec<u8> = world_sid().into_iter().chain([9, 9, 9]).collect();
        assert_eq!(sid_length(&padded), Some(12));
    }

    #[test]
    fn truncated_or_foreign_bytes_are_not_a_sid() {
        assert_eq!(sid_length(&[]), None);
        assert_eq!(sid_length(&[1]), None);
        assert_eq!(sid_length(&world_sid()[..11]), None);
        assert_eq!(sid_length(&[2, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]), None);
        let too_many: Vec<u8> = [1u8, 16, 0, 0, 0, 0, 0, 5]
            .into_iter()
            .chain(std::iter::repeat_n(0, 64))
            .collect();
        assert_eq!(sid_length(&too_many), None);
    }

    #[test]
    fn a_sid_inside_its_buffer_is_copied_exactly() {
        let buffer: Vec<u8> = [7u8; 5].into_iter().chain(world_sid()).chain([8]).collect();
        let sid = buffer[5..].as_ptr().cast();
        assert_eq!(sid_in_buffer(&buffer, sid).unwrap(), world_sid());
    }

    #[test]
    fn a_pointer_outside_the_buffer_or_a_truncated_sid_is_refused() {
        let buffer = world_sid();
        let other = world_sid();
        assert!(sid_in_buffer(&buffer, other.as_ptr().cast()).is_err());
        assert!(sid_in_buffer(&buffer, buffer.as_ptr().wrapping_add(12).cast()).is_err());
        assert!(sid_in_buffer(&buffer[..11], buffer.as_ptr().cast()).is_err());
        assert!(sid_in_buffer(&buffer, std::ptr::null()).is_err());
    }
}
