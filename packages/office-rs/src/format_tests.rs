use std::path::Path;

use super::Format;

#[test]
fn office_extensions_map_to_their_family_whatever_the_case() {
    assert_eq!(Format::from_extension("DOCX"), Some(Format::Docx));
    assert_eq!(Format::from_extension(".dotx"), Some(Format::Docx));
    assert_eq!(Format::from_extension("xlsm"), Some(Format::Xlsx));
    assert_eq!(Format::from_extension("potx"), Some(Format::Pptx));
    assert_eq!(Format::from_extension("pdf"), Some(Format::Pdf));
}

#[test]
fn other_extensions_are_not_office_files() {
    assert_eq!(Format::from_extension("doc"), None);
    assert_eq!(Format::from_extension("txt"), None);
    assert_eq!(Format::from_path(Path::new("notes")), None);
}

#[test]
fn a_path_is_classified_by_its_extension() {
    assert_eq!(
        Format::from_path(Path::new("reports/Q3 Review.PPTX")),
        Some(Format::Pptx)
    );
}
