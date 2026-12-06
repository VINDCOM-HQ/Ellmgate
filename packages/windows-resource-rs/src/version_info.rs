use std::path::Path;

pub const COMPANY_NAME: &str = "VINDCOM";
pub const PRODUCT_NAME: &str = "Ellmgate";
pub const LEGAL_COPYRIGHT: &str = "Copyright © 2025–2026 VINDCOM. All rights reserved.";
pub const ICON_ID: u16 = 1;

const LANGUAGE_AND_CODE_PAGE: &str = "040904B0";
const TRANSLATION: &str = "0x409, 1200";
const FILE_OS_NT_WINDOWS32: &str = "0x40004";
const FILE_TYPE_APP: &str = "0x1";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Binary<'a> {
    pub shipped_name: &'a str,
    pub file_description: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionInfo {
    shipped_name: String,
    file_description: String,
    version: String,
    numeric: [u16; 4],
}

impl VersionInfo {
    pub fn new(binary: &Binary<'_>, version: &str) -> Result<Self, String> {
        check_text("shipped name", binary.shipped_name)?;
        check_text("file description", binary.file_description)?;
        if binary.shipped_name.contains(['/', '\\', '.']) {
            return Err(format!(
                "the shipped name {:?} must be a bare file stem without folders or an extension",
                binary.shipped_name
            ));
        }
        let parsed = ellmgate_product_version::parse(version)
            .map_err(|error| format!("the product version {version:?} is not valid: {error}"))?;
        let (major, minor, patch) = parsed.core();
        Ok(Self {
            shipped_name: binary.shipped_name.to_string(),
            file_description: binary.file_description.to_string(),
            version: parsed.as_str().to_string(),
            numeric: [part(major)?, part(minor)?, part(patch)?, 0],
        })
    }

    pub fn numeric_version(&self) -> [u16; 4] {
        self.numeric
    }

    pub fn original_filename(&self) -> String {
        format!("{}.exe", self.shipped_name)
    }

    pub fn string_fields(&self) -> Vec<(&'static str, String)> {
        vec![
            ("CompanyName", COMPANY_NAME.to_string()),
            ("FileDescription", self.file_description.clone()),
            ("FileVersion", self.version.clone()),
            ("InternalName", self.shipped_name.clone()),
            ("LegalCopyright", LEGAL_COPYRIGHT.to_string()),
            ("OriginalFilename", self.original_filename()),
            ("ProductName", PRODUCT_NAME.to_string()),
            ("ProductVersion", self.version.clone()),
        ]
    }

    pub fn rc_source(&self, icon: &Path) -> String {
        let numeric = self
            .numeric
            .iter()
            .map(u16::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let values = self
            .string_fields()
            .into_iter()
            .map(|(key, value)| format!("      VALUE \"{key}\", \"{}\"\n", rc_escape(&value)))
            .collect::<String>();
        [
            String::from("#pragma code_page(65001)\n"),
            format!(
                "{ICON_ID} ICON \"{}\"\n",
                rc_escape(&icon.display().to_string())
            ),
            String::from("1 VERSIONINFO\n"),
            format!("FILEVERSION {numeric}\n"),
            format!("PRODUCTVERSION {numeric}\n"),
            String::from("FILEFLAGSMASK 0x3F\n"),
            String::from("FILEFLAGS 0x0\n"),
            format!("FILEOS {FILE_OS_NT_WINDOWS32}\n"),
            format!("FILETYPE {FILE_TYPE_APP}\n"),
            String::from("FILESUBTYPE 0x0\n"),
            String::from("BEGIN\n"),
            String::from("  BLOCK \"StringFileInfo\"\n"),
            String::from("  BEGIN\n"),
            format!("    BLOCK \"{LANGUAGE_AND_CODE_PAGE}\"\n"),
            String::from("    BEGIN\n"),
            values,
            String::from("    END\n"),
            String::from("  END\n"),
            String::from("  BLOCK \"VarFileInfo\"\n"),
            String::from("  BEGIN\n"),
            format!("    VALUE \"Translation\", {TRANSLATION}\n"),
            String::from("  END\n"),
            String::from("END\n"),
        ]
        .concat()
    }
}

fn part(value: u64) -> Result<u16, String> {
    u16::try_from(value).map_err(|_| {
        format!(
            "the version number {value} does not fit a Windows version resource field (0 to 65535)"
        )
    })
}

fn check_text(label: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("the {label} is empty"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!(
            "the {label} {value:?} contains a control character"
        ));
    }
    Ok(())
}

fn rc_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\"\"")
}

#[cfg(test)]
#[path = "version_info_tests.rs"]
mod tests;
