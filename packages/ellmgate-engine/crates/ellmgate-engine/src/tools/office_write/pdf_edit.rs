use super::*;

pub(super) fn pdf_number(object: &Object) -> f64 {
    object
        .as_i64()
        .map(|value| value as f64)
        .or_else(|_| object.as_f32().map(|value| value as f64))
        .unwrap_or(0.0)
}

pub(super) fn pdf_page_size(doc: &Document, page_id: ObjectId) -> (f64, f64) {
    if let Ok(dict) = doc.get_dictionary(page_id)
        && let Ok(media) = dict.get(b"MediaBox")
        && let Ok(values) = media.as_array()
        && values.len() == 4
    {
        let x0 = pdf_number(&values[0]);
        let y0 = pdf_number(&values[1]);
        let x1 = pdf_number(&values[2]);
        let y1 = pdf_number(&values[3]);
        return ((x1 - x0).abs(), (y1 - y0).abs());
    }
    (PDF_PAGE_W, PDF_PAGE_H)
}

pub(super) fn pdf_xobject_name(id: ObjectId) -> String {
    format!("Ell{}_{}", id.0, id.1)
}

pub(super) fn pdf_invoke_xobject(name: &str) -> Vec<Operation> {
    vec![
        Operation::new("q", vec![]),
        Operation::new("Do", vec![Object::Name(name.as_bytes().to_vec())]),
        Operation::new("Q", vec![]),
    ]
}

pub(super) fn pdf_append_content(
    doc: &mut Document,
    page_id: ObjectId,
    operations: Vec<Operation>,
) -> anyhow::Result<()> {
    let content = Content { operations };
    let stream_id = doc.add_object(Stream::new(Dictionary::new(), content.encode()?));
    let page = doc.get_dictionary_mut(page_id)?;
    let existing = page.get(b"Contents").ok().cloned();
    match existing {
        Some(Object::Array(mut items)) => {
            items.push(Object::Reference(stream_id));
            page.set("Contents", items);
        }
        Some(other) => {
            page.set("Contents", vec![other, Object::Reference(stream_id)]);
        }
        None => {
            page.set("Contents", Object::Reference(stream_id));
        }
    }
    Ok(())
}

pub(super) fn pdf_merge(files: &[String]) -> anyhow::Result<Vec<u8>> {
    let mut max_id = 1u32;
    let mut documents_pages: std::collections::BTreeMap<ObjectId, Object> =
        std::collections::BTreeMap::new();
    let mut documents_objects: std::collections::BTreeMap<ObjectId, Object> =
        std::collections::BTreeMap::new();
    let mut document = Document::with_version("1.5");

    for file in files {
        let bytes = crate::tools::path_guard::read_file(std::path::Path::new(file))?;
        let mut doc = Document::load_mem(&bytes)?;
        doc.renumber_objects_with(max_id);
        max_id = doc.max_id + 1;

        for object_id in doc.get_pages().into_values() {
            let object = doc.get_object(object_id)?.to_owned();
            documents_pages.insert(object_id, object);
        }
        documents_objects.extend(doc.objects);
    }

    let mut catalog_object: Option<(ObjectId, Object)> = None;
    let mut pages_object: Option<(ObjectId, Object)> = None;

    for (object_id, object) in documents_objects.into_iter() {
        match object.type_name().unwrap_or(b"") {
            b"Catalog" => {
                let id = catalog_object.map(|(id, _)| id).unwrap_or(object_id);
                catalog_object = Some((id, object));
            }
            b"Pages" => {
                if let Ok(dict) = object.as_dict() {
                    let mut dict = dict.clone();
                    if let Some((_, ref previous)) = pages_object
                        && let Ok(old) = previous.as_dict()
                    {
                        dict.extend(old);
                    }
                    let id = pages_object.map(|(id, _)| id).unwrap_or(object_id);
                    pages_object = Some((id, Object::Dictionary(dict)));
                }
            }
            b"Page" | b"Outlines" | b"Outline" => {}
            _ => {
                document.objects.insert(object_id, object);
            }
        }
    }

    let (pages_id, pages_value) = pages_object
        .ok_or_else(|| anyhow::anyhow!("Merge failed: no Pages root in source PDFs."))?;
    let (catalog_id, catalog_value) = catalog_object
        .ok_or_else(|| anyhow::anyhow!("Merge failed: no Catalog root in source PDFs."))?;

    for (object_id, object) in &documents_pages {
        if let Ok(dict) = object.as_dict() {
            let mut dict = dict.clone();
            dict.set("Parent", pages_id);
            document
                .objects
                .insert(*object_id, Object::Dictionary(dict));
        }
    }

    if let Ok(dict) = pages_value.as_dict() {
        let mut dict = dict.clone();
        dict.set("Count", documents_pages.len() as u32);
        dict.set(
            "Kids",
            documents_pages
                .keys()
                .cloned()
                .map(Object::Reference)
                .collect::<Vec<_>>(),
        );
        document.objects.insert(pages_id, Object::Dictionary(dict));
    }

    if let Ok(dict) = catalog_value.as_dict() {
        let mut dict = dict.clone();
        dict.set("Pages", pages_id);
        dict.remove(b"Outlines");
        document
            .objects
            .insert(catalog_id, Object::Dictionary(dict));
    }

    document.trailer.set("Root", catalog_id);
    document.max_id = document.objects.len() as u32;
    document.renumber_objects();

    let mut buffer = Vec::new();
    document.save_to(&mut buffer)?;
    Ok(buffer)
}

pub(super) fn parse_page_range(range: &str, total: i64) -> Vec<u32> {
    let mut pages = Vec::new();
    for part in range.split(',') {
        let trimmed = part.trim();
        if let Some((start_str, end_str)) = trimmed.split_once('-') {
            let start = start_str.trim().parse::<i64>().unwrap_or(1).max(1);
            let end = end_str.trim().parse::<i64>().unwrap_or(0).min(total);
            for page in start..=end {
                pages.push(page as u32);
            }
        } else if let Ok(page) = trimmed.parse::<i64>()
            && page >= 1
            && page <= total
        {
            pages.push(page as u32);
        }
    }
    pages
}

pub(super) fn split_base(path: &str) -> &str {
    if path.to_lowercase().ends_with(".pdf") {
        &path[..path.len() - 4]
    } else {
        path
    }
}

pub fn generated_paths(file_path: &str, spec: &Value) -> Vec<String> {
    let operations = spec
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut paths = vec![file_path.to_string()];
    for operation in &operations {
        if operation.get("type").and_then(Value::as_str) == Some("split") {
            let parts = string_array(operation.get("pageRanges")).len();
            paths.extend(
                (1..=parts).map(|index| format!("{}_part{index}.pdf", split_base(file_path))),
            );
        }
    }
    paths
}

pub(super) fn pdf_split(
    path: &std::path::Path,
    ranges: &[String],
) -> anyhow::Result<Vec<(std::path::PathBuf, Vec<u8>)>> {
    let bytes = crate::tools::path_guard::read_file(path)?;
    let total = Document::load_mem(&bytes)?.get_pages().len() as i64;

    let path_str = path.to_string_lossy().to_string();
    let base = split_base(&path_str).to_string();

    let mut outputs = Vec::new();
    for (index, range) in ranges.iter().enumerate() {
        let keep: std::collections::HashSet<u32> =
            parse_page_range(range, total).into_iter().collect();
        let mut doc = Document::load_mem(&bytes)?;
        let all: Vec<u32> = doc.get_pages().into_keys().collect();
        let to_delete: Vec<u32> = all
            .into_iter()
            .filter(|number| !keep.contains(number))
            .collect();
        doc.delete_pages(&to_delete);
        doc.prune_objects();

        let mut buffer = Vec::new();
        doc.save_to(&mut buffer)?;
        let out_path = std::path::PathBuf::from(format!("{base}_part{}.pdf", index + 1));
        outputs.push((out_path, buffer));
    }
    Ok(outputs)
}

pub(super) fn pdf_rotate(
    path: &std::path::Path,
    pages: &[i64],
    degrees: i64,
) -> anyhow::Result<Vec<u8>> {
    let bytes = crate::tools::path_guard::read_file(path)?;
    let mut doc = Document::load_mem(&bytes)?;
    let page_map = doc.get_pages();

    for &page_number in pages {
        if page_number < 1 {
            continue;
        }
        if let Some(&page_id) = page_map.get(&(page_number as u32)) {
            let dict = doc.get_dictionary_mut(page_id)?;
            let current = dict
                .get(b"Rotate")
                .ok()
                .and_then(|value| value.as_i64().ok())
                .unwrap_or(0);
            let mut normalized = (current + degrees) % 360;
            if normalized < 0 {
                normalized += 360;
            }
            dict.set("Rotate", Object::Integer(normalized));
        }
    }

    let mut buffer = Vec::new();
    doc.save_to(&mut buffer)?;
    Ok(buffer)
}

pub(super) fn pdf_add_text(path: &std::path::Path, operation: &Value) -> anyhow::Result<Vec<u8>> {
    let bytes = crate::tools::path_guard::read_file(path)?;
    let mut doc = Document::load_mem(&bytes)?;

    let text = operation.get("text").and_then(Value::as_str).unwrap_or("");
    let page_number = operation.get("page").and_then(Value::as_i64).unwrap_or(1);
    let x = operation.get("x").and_then(Value::as_f64).unwrap_or(0.0);
    let y = operation.get("y").and_then(Value::as_f64).unwrap_or(0.0);
    let font_size = operation
        .get("fontSize")
        .and_then(Value::as_f64)
        .unwrap_or(12.0);

    let page_map = doc.get_pages();
    if let Some(&page_id) = page_map.get(&(page_number.max(1) as u32)) {
        let font_id = doc.add_object(pdf_font_dict("Helvetica"));
        let operations = vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), font_size.into()]),
            Operation::new("rg", vec![0.into(), 0.into(), 0.into()]),
            Operation::new("Td", vec![x.into(), y.into()]),
            Operation::new("Tj", vec![Object::string_literal(text)]),
            Operation::new("ET", vec![]),
        ];
        let xobject = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 14400.into(), 14400.into()],
                "Resources" => dictionary! {
                    "Font" => dictionary! { "F1" => font_id },
                },
            },
            Content { operations }.encode()?,
        );
        let xobject_id = doc.add_object(xobject);
        let name = pdf_xobject_name(xobject_id);
        doc.add_xobject(page_id, name.as_bytes().to_vec(), xobject_id)?;
        pdf_append_content(&mut doc, page_id, pdf_invoke_xobject(&name))?;
    }

    let mut buffer = Vec::new();
    doc.save_to(&mut buffer)?;
    Ok(buffer)
}

pub(super) fn pdf_add_watermark(
    path: &std::path::Path,
    operation: &Value,
) -> anyhow::Result<Vec<u8>> {
    let bytes = crate::tools::path_guard::read_file(path)?;
    let mut doc = Document::load_mem(&bytes)?;

    let text = operation.get("text").and_then(Value::as_str).unwrap_or("");
    let font_size = operation
        .get("fontSize")
        .and_then(Value::as_f64)
        .unwrap_or(48.0);
    let opacity = operation
        .get("opacity")
        .and_then(Value::as_f64)
        .unwrap_or(0.15);
    let angle = std::f64::consts::FRAC_PI_4;
    let cos_a = angle.cos();
    let sin_a = angle.sin();
    let text_width = pdf_text_width(text, font_size, true);

    let page_ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
    for page_id in page_ids {
        let (width, height) = pdf_page_size(&doc, page_id);
        let x = (width - text_width) / 2.0;
        let y = height / 2.0;

        let font_id = doc.add_object(pdf_font_dict("Helvetica-Bold"));
        let gs_id = doc.add_object(dictionary! {
            "Type" => "ExtGState",
            "ca" => opacity,
            "CA" => opacity,
        });
        let operations = vec![
            Operation::new("rg", vec![0.7.into(), 0.7.into(), 0.7.into()]),
            Operation::new("gs", vec!["GsEll".into()]),
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), font_size.into()]),
            Operation::new(
                "Tm",
                vec![
                    cos_a.into(),
                    sin_a.into(),
                    (-sin_a).into(),
                    cos_a.into(),
                    x.into(),
                    y.into(),
                ],
            ),
            Operation::new("Tj", vec![Object::string_literal(text)]),
            Operation::new("ET", vec![]),
        ];
        let xobject = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![(-5000).into(), (-5000).into(), 20000.into(), 20000.into()],
                "Resources" => dictionary! {
                    "Font" => dictionary! { "F1" => font_id },
                    "ExtGState" => dictionary! { "GsEll" => gs_id },
                },
            },
            Content { operations }.encode()?,
        );
        let xobject_id = doc.add_object(xobject);
        let name = pdf_xobject_name(xobject_id);
        doc.add_xobject(page_id, name.as_bytes().to_vec(), xobject_id)?;
        pdf_append_content(&mut doc, page_id, pdf_invoke_xobject(&name))?;
    }

    let mut buffer = Vec::new();
    doc.save_to(&mut buffer)?;
    Ok(buffer)
}

pub(super) fn edit_pdf(path: &std::path::Path, spec: &Value) -> anyhow::Result<Vec<String>> {
    let display = |target: &std::path::Path| target.to_string_lossy().replace('\\', "/");
    let mut outputs = Vec::new();
    let operations = spec
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    for operation in &operations {
        match operation.get("type").and_then(Value::as_str) {
            Some("merge") => {
                let files = string_array(operation.get("files"));
                let bytes = pdf_merge(&files)?;
                write_file(path, &bytes)?;
                outputs.push(display(path));
            }
            Some("split") => {
                let ranges = string_array(operation.get("pageRanges"));
                for (part_path, bytes) in pdf_split(path, &ranges)? {
                    write_file(&part_path, &bytes)?;
                    outputs.push(display(&part_path));
                }
            }
            Some("rotate") => {
                let pages: Vec<i64> = operation
                    .get("pages")
                    .and_then(Value::as_array)
                    .map(|items| items.iter().filter_map(Value::as_i64).collect())
                    .unwrap_or_default();
                let degrees = operation
                    .get("degrees")
                    .and_then(Value::as_i64)
                    .unwrap_or(90);
                let bytes = pdf_rotate(path, &pages, degrees)?;
                write_file(path, &bytes)?;
                outputs.push(display(path));
            }
            Some("addText") => {
                let bytes = pdf_add_text(path, operation)?;
                write_file(path, &bytes)?;
                outputs.push(display(path));
            }
            Some("addWatermark") => {
                let bytes = pdf_add_watermark(path, operation)?;
                write_file(path, &bytes)?;
                outputs.push(display(path));
            }
            _ => {}
        }
    }

    Ok(outputs)
}
