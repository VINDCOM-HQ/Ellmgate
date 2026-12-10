use super::*;

pub(super) struct StringIndex {
    pub(super) order: Vec<String>,
    pub(super) lookup: std::collections::HashMap<String, usize>,
}

impl StringIndex {
    pub(super) fn new() -> Self {
        Self {
            order: Vec::new(),
            lookup: std::collections::HashMap::new(),
        }
    }

    pub(super) fn from_strings(strings: &[String]) -> Self {
        let mut index = Self::new();
        for (position, value) in strings.iter().enumerate() {
            index.order.push(value.clone());
            index.lookup.insert(value.clone(), position);
        }
        index
    }

    pub(super) fn get_or_insert(&mut self, value: &str) -> usize {
        if let Some(&position) = self.lookup.get(value) {
            return position;
        }
        let position = self.order.len();
        self.order.push(value.to_string());
        self.lookup.insert(value.to_string(), position);
        position
    }

    pub(super) fn keys(&self) -> &[String] {
        &self.order
    }

    pub(super) fn len(&self) -> usize {
        self.order.len()
    }
}

pub(super) fn col_ref(column: usize) -> String {
    let mut reference = String::new();
    let mut remaining = column as i64;
    loop {
        let letter = (b'A' + (remaining % 26) as u8) as char;
        reference.insert(0, letter);
        remaining = remaining / 26 - 1;
        if remaining < 0 {
            break;
        }
    }
    reference
}

pub(super) fn build_sheet_xml(data: &Value, index: &mut StringIndex, sheet_index: usize) -> String {
    let empty_rows: Vec<Value> = Vec::new();
    let rows_data = data.as_array().unwrap_or(&empty_rows);
    let mut rows_xml: Vec<String> = Vec::new();
    let mut max_col = 0usize;

    for (row_number, row_value) in rows_data.iter().enumerate() {
        let empty_row: Vec<Value> = Vec::new();
        let row = row_value.as_array().unwrap_or(&empty_row);
        let mut cells: Vec<String> = Vec::new();

        for (column, value) in row.iter().enumerate() {
            if value.is_null() {
                continue;
            }
            let reference = format!("{}{}", col_ref(column), row_number + 1);
            match value {
                Value::String(text) => {
                    let string_id = index.get_or_insert(text);
                    cells.push(format!(
                        r#"      <c r="{reference}" t="s"><v>{string_id}</v></c>"#
                    ));
                }
                Value::Bool(flag) => {
                    cells.push(format!(
                        r#"      <c r="{reference}" t="b"><v>{}</v></c>"#,
                        if *flag { 1 } else { 0 }
                    ));
                }
                Value::Number(number) => {
                    cells.push(format!(r#"      <c r="{reference}"><v>{number}</v></c>"#));
                }
                _ => {}
            }
        }

        if !cells.is_empty() {
            max_col = max_col.max(row.len());
            rows_xml.push(format!(
                "    <row r=\"{}\">\n{}\n    </row>",
                row_number + 1,
                cells.join("\n")
            ));
        }
    }

    let max_row = rows_data.len();
    let dimension = if max_row > 0 && max_col > 0 {
        format!("A1:{}{}", col_ref(max_col - 1), max_row)
    } else {
        String::from("A1")
    };
    let tab_selected = if sheet_index == 0 {
        r#" tabSelected="1""#
    } else {
        ""
    };

    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="{dimension}"/>
  <sheetViews>
    <sheetView{tab_selected} workbookViewId="0"/>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="15"/>
  <sheetData>
{rows}
  </sheetData>
</worksheet>"#,
        rows = rows_xml.join("\n")
    )
}

pub(super) fn build_shared_strings_xml(index: &StringIndex) -> String {
    let items: String = index
        .keys()
        .iter()
        .map(|value| format!(r#"  <si><t>{}</t></si>"#, escape_xml(value)))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{count}" uniqueCount="{count}">
{items}
</sst>"#,
        count = index.len()
    )
}

pub(super) fn parse_shared_strings(xml: &str) -> anyhow::Result<Vec<String>> {
    let si_pattern = Regex::new(r"(?s)<si>(.*?)</si>")?;
    let t_pattern = Regex::new(r"(?s)<t[^>]*>(.*?)</t>")?;
    let mut strings = Vec::new();
    for si in si_pattern.captures_iter(xml) {
        let content = si.get(1).map(|m| m.as_str()).unwrap_or("");
        let mut parts = String::new();
        for t in t_pattern.captures_iter(content) {
            parts.push_str(&unescape_xml(t.get(1).map(|m| m.as_str()).unwrap_or("")));
        }
        strings.push(parts);
    }
    Ok(strings)
}

pub(super) fn parse_workbook_count(xml: &str) -> anyhow::Result<usize> {
    let pattern = Regex::new(r#"<sheet\s[^>]*?name="([^"]*)"[^>]*?r:id="([^"]*)"[^>]*?/>"#)?;
    Ok(pattern.captures_iter(xml).count())
}

pub(super) fn xlsx_add_sheets(entries: &mut ZipEntries, sheets: &[Value]) -> anyhow::Result<()> {
    let workbook = match entry_string(entries, "xl/workbook.xml") {
        Some(value) => value,
        None => return Ok(()),
    };
    let existing_count = parse_workbook_count(&workbook)?;

    let mut index = match entry_string(entries, "xl/sharedStrings.xml") {
        Some(value) => StringIndex::from_strings(&parse_shared_strings(&value)?),
        None => StringIndex::new(),
    };

    for (i, sheet) in sheets.iter().enumerate() {
        let number = existing_count + i + 1;
        let empty = Value::Null;
        let data = sheet.get("data").unwrap_or(&empty);
        let xml = build_sheet_xml(data, &mut index, number - 1);
        entry_set(
            entries,
            &format!("xl/worksheets/sheet{number}.xml"),
            xml.into_bytes(),
        );
    }
    entry_set(
        entries,
        "xl/sharedStrings.xml",
        build_shared_strings_xml(&index).into_bytes(),
    );

    let workbook_rels = match entry_string(entries, "xl/_rels/workbook.xml.rels") {
        Some(value) => value,
        None => return Ok(()),
    };
    let rid_pattern = Regex::new(r#"Id="rId(\d+)""#)?;
    let max_rid = max_captured_number(&workbook_rels, &rid_pattern, 0);

    let new_sheet_entries: String = sheets
        .iter()
        .enumerate()
        .map(|(i, sheet)| {
            let number = existing_count + i + 1;
            let rid = max_rid + 1 + i as i64;
            format!(
                r#"    <sheet name="{}" sheetId="{number}" r:id="rId{rid}"/>"#,
                escape_xml(sheet.get("name").and_then(Value::as_str).unwrap_or(""))
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let updated_workbook = replace_first(
        &workbook,
        "</sheets>",
        &format!("{new_sheet_entries}\n  </sheets>"),
    );
    entry_set(entries, "xl/workbook.xml", updated_workbook.into_bytes());

    let new_rels: String = sheets
        .iter()
        .enumerate()
        .map(|(i, _)| {
            let rid = max_rid + 1 + i as i64;
            let number = existing_count + i + 1;
            format!(
                r#"  <Relationship Id="rId{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{number}.xml"/>"#
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let updated_rels = replace_first(
        &workbook_rels,
        "</Relationships>",
        &format!("{new_rels}\n</Relationships>"),
    );
    entry_set(
        entries,
        "xl/_rels/workbook.xml.rels",
        updated_rels.into_bytes(),
    );

    let content_types = match entry_string(entries, "[Content_Types].xml") {
        Some(value) => value,
        None => return Ok(()),
    };
    let new_overrides: String = sheets
        .iter()
        .enumerate()
        .map(|(i, _)| {
            let number = existing_count + i + 1;
            format!(
                r#"  <Override PartName="/xl/worksheets/sheet{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let updated_content_types = replace_first(
        &content_types,
        "</Types>",
        &format!("{new_overrides}\n</Types>"),
    );
    entry_set(
        entries,
        "[Content_Types].xml",
        updated_content_types.into_bytes(),
    );

    Ok(())
}

pub(super) fn edit_xlsx(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let data = read_office_input(path)?;
    let mut entries = read_zip_entries(&data)?;
    let text_pattern = Regex::new(r"(?s)(<t[^>]*>)(.*?)(</t>)")?;
    let operations = spec
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    for operation in &operations {
        match operation.get("type").and_then(Value::as_str) {
            Some("replaceText") => {
                let find = operation.get("find").and_then(Value::as_str).unwrap_or("");
                let replace = operation
                    .get("replace")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(xml) = entry_string(&entries, "xl/sharedStrings.xml") {
                    let updated = replace_text_in_tags(&xml, &text_pattern, find, replace);
                    entry_set(&mut entries, "xl/sharedStrings.xml", updated.into_bytes());
                }
            }
            Some("addSheets") => {
                let sheets = operation
                    .get("sheets")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                xlsx_add_sheets(&mut entries, &sheets)?;
            }
            _ => {}
        }
    }

    let bytes = write_zip_entries(&entries)?;
    write_file(path, &bytes)
}
