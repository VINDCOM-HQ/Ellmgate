use crate::testkit::pptx;
use crate::{Format, ReadOptions, read_view};

const TITLE: &str = r#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Market </a:t></a:r><a:r><a:t>outlook</a:t></a:r></a:p></p:txBody></p:sp>"#;
const BODY: &str = r#"<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Rates held</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>at 4.10%</a:t></a:r></a:p></p:txBody></p:sp>"#;
const PICTURE: &str = r#"<p:pic><p:nvPicPr><p:cNvPr id="4" name="Picture 3" descr="Branch map"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr></p:pic>"#;
const TABLE: &str = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Table 4"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Region</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Q3</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#;

fn read(bytes: &[u8], range: Option<&str>) -> String {
    let options = ReadOptions {
        range: range.map(str::to_string),
        max_lines: None,
    };
    read_view(Format::Pptx, bytes, &options).unwrap()
}

#[test]
fn summarises_the_deck_and_lists_each_slide_with_its_layout() {
    let bytes = pptx(&[TITLE, BODY], &[]);
    let out = read(&bytes, None);
    assert!(
        out.starts_with("PowerPoint presentation, 2 slides, 16:9 (33.9 × 19.1 cm)"),
        "{out}"
    );
    assert!(
        out.contains("slide 1  layout \"Title and Content\""),
        "{out}"
    );
    assert!(
        out.contains("slide 2  layout \"Title and Content\""),
        "{out}"
    );
}

#[test]
fn shapes_are_located_by_slide_and_shape_id() {
    let bytes = pptx(&[&format!("{TITLE}{BODY}")], &[]);
    let out = read(&bytes, None);
    assert!(
        out.contains("s1.2  [title] \"Title 1\": Market outlook"),
        "{out}"
    );
    assert!(out.contains("s1.3  [placeholder] \"Content 2\""), "{out}");
    assert!(out.contains("s1.3.p1  • Rates held"), "{out}");
    assert!(out.contains("s1.3.p2    • at 4.10%"), "{out}");
}

#[test]
fn pictures_tables_and_groups_are_described() {
    let group = format!(
        r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name="Group 8"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>{PICTURE}</p:grpSp>"#
    );
    let bytes = pptx(&[&format!("{group}{TABLE}")], &[]);
    let out = read(&bytes, None);
    assert!(
        out.contains("s1.4  [image] \"Picture 3\": Branch map"),
        "{out}"
    );
    assert!(out.contains("s1.5  [table 1×2] \"Table 4\""), "{out}");
    assert!(out.contains("s1.5.r1  | Region | Q3 |"), "{out}");
}

#[test]
fn speaker_notes_follow_their_slide() {
    let bytes = pptx(&[TITLE], &[(1, "Mention the RBA statement")]);
    let out = read(&bytes, None);
    assert!(out.contains("s1.notes  Mention the RBA statement"), "{out}");
}

#[test]
fn a_slide_range_limits_the_view() {
    let bytes = pptx(&[TITLE, BODY, PICTURE], &[]);
    let out = read(&bytes, Some("2-3"));
    assert!(!out.contains("slide 1 "), "{out}");
    assert!(out.contains("slide 2 "), "{out}");
    assert!(out.contains("s3.4  [image]"), "{out}");
}
