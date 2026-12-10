use crate::testkit::{docx, docx_with};
use crate::{Format, ReadOptions, read_view};

fn view(bytes: &[u8]) -> String {
    read_view(Format::Docx, bytes, &ReadOptions::default()).unwrap()
}

#[test]
fn numbers_body_blocks_and_names_their_style() {
    let out = view(&docx(
        r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Summary</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Hel</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>lo</w:t></w:r></w:p>"#,
    ));
    assert!(out.starts_with("Word document, 2 blocks"), "{out}");
    assert!(out.contains("b1  [Heading1] Summary"), "{out}");
    assert!(out.contains("b2  [Normal] Hello"), "{out}");
}

#[test]
fn tables_show_a_header_line_and_one_line_per_row() {
    let cell = |text: &str| format!("<w:tc><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>");
    let body = format!(
        "<w:tbl><w:tr>{}{}</w:tr><w:tr>{}{}</w:tr></w:tbl>",
        cell("Region"),
        cell("Q3"),
        cell("APAC"),
        cell("1,190")
    );
    let out = view(&docx(&body));
    assert!(out.contains("b1  [Table 2×2]"), "{out}");
    assert!(out.contains("b1.r1  | Region | Q3 |"), "{out}");
    assert!(out.contains("b1.r2  | APAC | 1,190 |"), "{out}");
}

#[test]
fn list_paragraphs_are_indented_by_level() {
    let out = view(&docx(
        r#"<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Nested point</w:t></w:r></w:p>"#,
    ));
    assert!(
        out.contains("b1  [ListParagraph]   - Nested point"),
        "{out}"
    );
}

#[test]
fn hyperlinks_breaks_tabs_and_tracked_changes_are_visible() {
    let out = view(&docx(
        r#"<w:p><w:hyperlink r:id="rId9"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:r><w:tab/><w:t>a</w:t><w:br/><w:t>b</w:t></w:r><w:ins><w:r><w:t>new</w:t></w:r></w:ins><w:del><w:r><w:delText>old</w:delText></w:r></w:del></w:p>"#,
    ));
    assert!(out.contains("site\ta ↵ b[+new+][-old-]"), "{out}");
    assert!(out.contains("tracked changes"), "{out}");
}

#[test]
fn images_and_field_codes_render_as_readable_markers() {
    let out = view(&docx(
        r#"<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="Org chart"/></wp:inline></w:drawing></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:t>end</w:t></w:r></w:p>"#,
    ));
    assert!(out.contains("[image: Org chart]end"), "{out}");
    assert!(!out.contains("PAGE"), "{out}");
}

#[test]
fn content_controls_count_as_one_block() {
    let out = view(&docx(
        r#"<w:sdt><w:sdtContent><w:p><w:r><w:t>Contents</w:t></w:r></w:p><w:p><w:r><w:t>Intro 1</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p><w:r><w:t>After</w:t></w:r></w:p>"#,
    ));
    assert!(
        out.contains("b1  [Content control] Contents / Intro 1"),
        "{out}"
    );
    assert!(out.contains("b2  [Normal] After"), "{out}");
}

#[test]
fn footnotes_headers_and_footers_follow_the_body() {
    let rels = r#"<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://x/relationships/header" Target="header1.xml"/><Relationship Id="rId2" Type="http://x/relationships/footer" Target="footer1.xml"/><Relationship Id="rId3" Type="http://x/relationships/footnotes" Target="footnotes.xml"/></Relationships>"#;
    let header = r#"<w:hdr xmlns:w="urn:w"><w:p><w:r><w:t>Internal</w:t></w:r></w:p></w:hdr>"#;
    let footer = r#"<w:ftr xmlns:w="urn:w"><w:p><w:r><w:t>Page</w:t></w:r></w:p></w:ftr>"#;
    let notes = r#"<w:footnotes xmlns:w="urn:w"><w:footnote w:id="0" w:type="separator"><w:p/></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>Source: group risk.</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
    let bytes = docx_with(
        r#"<w:p><w:r><w:t>Body</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>"#,
        &[
            ("word/_rels/document.xml.rels", rels),
            ("word/header1.xml", header),
            ("word/footer1.xml", footer),
            ("word/footnotes.xml", notes),
        ],
    );
    let out = view(&bytes);
    assert!(out.contains("b1  [Normal] Body[^1]"), "{out}");
    assert!(out.contains("header1  Internal"), "{out}");
    assert!(out.contains("footer1  Page"), "{out}");
    assert!(out.contains("fn1  Source: group risk."), "{out}");
    assert!(!out.contains("fn0"), "{out}");
}

#[test]
fn a_package_without_a_document_part_is_malformed() {
    let bytes = crate::testkit::zip_text(&[("a.xml", "<a/>")]);
    assert!(read_view(Format::Docx, &bytes, &ReadOptions::default()).is_err());
}

#[test]
fn long_paragraphs_wrap_instead_of_being_cut() {
    let words = "word ".repeat(200);
    let out = view(&docx(&format!(
        r#"<w:p><w:r><w:t>{}</w:t></w:r></w:p>"#,
        words.trim_end()
    )));
    assert!(out.lines().all(|line| line.chars().count() <= 420), "{out}");
    assert_eq!(out.matches("word").count(), 200);
}
