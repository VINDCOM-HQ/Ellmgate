use std::ffi::{OsStr, OsString};
use std::fmt;

use clap_lex::RawArgs;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NonUnicodeArgument {
    pub position: usize,
}

impl fmt::Display for NonUnicodeArgument {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "argument {} is not valid Unicode", self.position)
    }
}

impl std::error::Error for NonUnicodeArgument {}

pub fn arguments_os() -> Vec<OsString> {
    after_program_name(&RawArgs::from_args())
}

pub fn arguments() -> Result<Vec<String>, NonUnicodeArgument> {
    unicode(arguments_os())
}

fn after_program_name(raw: &RawArgs) -> Vec<OsString> {
    let mut cursor = raw.cursor();
    if raw.next_os(&mut cursor).is_none() {
        return Vec::new();
    }
    raw.remaining(&mut cursor)
        .map(OsStr::to_os_string)
        .collect()
}

fn unicode(values: Vec<OsString>) -> Result<Vec<String>, NonUnicodeArgument> {
    values
        .into_iter()
        .enumerate()
        .map(|(index, value)| {
            value.into_string().map_err(|_| NonUnicodeArgument {
                position: index + 1,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(values: &[&str]) -> RawArgs {
        RawArgs::new(values.iter().copied())
    }

    #[test]
    fn the_program_name_is_never_returned() {
        assert_eq!(
            after_program_name(&raw(&["/forged/name", "serve", "--port", "1"])),
            vec!["serve", "--port", "1"]
        );
    }

    #[test]
    fn no_arguments_after_the_program_name_is_empty() {
        assert!(after_program_name(&raw(&["ellmgate-engine"])).is_empty());
        assert!(after_program_name(&raw(&[])).is_empty());
    }

    #[test]
    fn escapes_hyphens_and_empty_values_are_passed_through_verbatim() {
        assert_eq!(
            after_program_name(&raw(&["program", "--", "-x", "", "--", "-", "--a=b"])),
            vec!["--", "-x", "", "--", "-", "--a=b"]
        );
    }

    #[test]
    fn unicode_arguments_are_returned_in_order() {
        let values = vec![OsString::from("bot"), OsString::from("café")];
        assert_eq!(
            unicode(values),
            Ok(vec!["bot".to_string(), "café".to_string()])
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_non_unicode_argument_is_reported_by_position() {
        use std::os::unix::ffi::OsStringExt;
        let values = vec![OsString::from("ok"), OsString::from_vec(vec![0x66, 0xff])];
        assert_eq!(unicode(values), Err(NonUnicodeArgument { position: 2 }));
    }

    #[cfg(windows)]
    #[test]
    fn a_non_unicode_argument_is_reported_by_position() {
        use std::os::windows::ffi::OsStringExt;
        let values = vec![OsString::from("ok"), OsString::from_wide(&[0x66, 0xd800])];
        assert_eq!(unicode(values), Err(NonUnicodeArgument { position: 2 }));
    }

    #[test]
    fn the_report_names_the_position() {
        assert_eq!(
            NonUnicodeArgument { position: 3 }.to_string(),
            "argument 3 is not valid Unicode"
        );
    }

    #[test]
    fn the_process_arguments_exclude_the_program_name() {
        let own = arguments_os();
        let image = crate::image_path().expect("image path");
        assert!(own.iter().all(|value| std::path::Path::new(value) != image));
    }
}
