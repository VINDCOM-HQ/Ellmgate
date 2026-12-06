use super::*;

pub(super) fn emu(inches: f64) -> i64 {
    (inches * 914_400.0).round() as i64
}

pub(super) fn font_sz(points: f64) -> i64 {
    (points * 100.0) as i64
}

pub(super) struct ShapeFrame {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) w: f64,
    pub(super) h: f64,
}

pub(super) struct TextStyle {
    pub(super) font_size: f64,
    pub(super) bold: bool,
    pub(super) is_title: bool,
}

pub(super) fn build_text_shape(
    shape_id: &mut i64,
    text: &str,
    frame: ShapeFrame,
    style: TextStyle,
) -> String {
    let ShapeFrame { x, y, w, h } = frame;
    let TextStyle {
        font_size,
        bold,
        is_title,
    } = style;
    let id = *shape_id;
    *shape_id += 1;
    let theme_font = if is_title { "+mj-lt" } else { "+mn-lt" };
    let bold_flag = if bold { "1" } else { "0" };
    format!(
        r#"      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="{id}" name="TextBox {id}"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="{ox}" y="{oy}"/>
            <a:ext cx="{cx}" cy="{cy}"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" rtlCol="0"/>
          <a:lstStyle/>
          <a:p>
            <a:r>
              <a:rPr lang="en-US" sz="{sz}" b="{bold_flag}" dirty="0">
                <a:solidFill><a:schemeClr val="dk1"/></a:solidFill>
                <a:latin typeface="{theme_font}"/>
              </a:rPr>
              <a:t>{content}</a:t>
            </a:r>
          </a:p>
        </p:txBody>
      </p:sp>"#,
        ox = emu(x),
        oy = emu(y),
        cx = emu(w),
        cy = emu(h),
        sz = font_sz(font_size),
        content = escape_xml(text)
    )
}

pub(super) fn build_bullet_shape(
    shape_id: &mut i64,
    items: &[String],
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    font_size: f64,
) -> String {
    let id = *shape_id;
    *shape_id += 1;
    let paragraphs: String = items
        .iter()
        .map(|item| {
            format!(
                r#"          <a:p>
            <a:pPr marL="342900" indent="-342900">
              <a:buChar char="•"/>
            </a:pPr>
            <a:r>
              <a:rPr lang="en-US" sz="{sz}" dirty="0">
                <a:solidFill><a:schemeClr val="dk1"/></a:solidFill>
                <a:latin typeface="+mn-lt"/>
              </a:rPr>
              <a:t>{content}</a:t>
            </a:r>
          </a:p>"#,
                sz = font_sz(font_size),
                content = escape_xml(item)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        r#"      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="{id}" name="TextBox {id}"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="{ox}" y="{oy}"/>
            <a:ext cx="{cx}" cy="{cy}"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          <a:noFill/>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square" rtlCol="0"/>
          <a:lstStyle/>
{paragraphs}
        </p:txBody>
      </p:sp>"#,
        ox = emu(x),
        oy = emu(y),
        cx = emu(w),
        cy = emu(h)
    )
}

pub(super) fn build_table_shape(
    shape_id: &mut i64,
    rows: &[Vec<String>],
    x: f64,
    y: f64,
    w: f64,
) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let col_count = rows[0].len();
    let col_width = emu(w / col_count as f64);
    let row_height = emu(0.4);
    let table_height = rows.len() as i64 * emu(0.4);
    let id = *shape_id;
    *shape_id += 1;

    let grid_cols: String = (0..col_count)
        .map(|_| format!(r#"            <a:gridCol w="{col_width}"/>"#))
        .collect::<Vec<_>>()
        .join("\n");

    let table_rows: String = rows
        .iter()
        .enumerate()
        .map(|(row_index, row)| {
            let is_header = row_index == 0;
            let bold_flag = if is_header { "1" } else { "0" };
            let fill = if is_header { "lt2" } else { "lt1" };
            let cells: String = row
                .iter()
                .map(|cell| {
                    format!(
                        r#"              <a:tc>
                <a:txBody>
                  <a:bodyPr/>
                  <a:lstStyle/>
                  <a:p>
                    <a:r>
                      <a:rPr lang="en-US" sz="{sz}" b="{bold_flag}" dirty="0">
                        <a:solidFill><a:schemeClr val="dk1"/></a:solidFill>
                        <a:latin typeface="+mn-lt"/>
                      </a:rPr>
                      <a:t>{content}</a:t>
                    </a:r>
                  </a:p>
                </a:txBody>
                <a:tcPr>
                  <a:solidFill><a:schemeClr val="{fill}"/></a:solidFill>
                  <a:lnL w="6350"><a:solidFill><a:schemeClr val="dk1"><a:alpha val="25000"/></a:schemeClr></a:solidFill></a:lnL>
                  <a:lnR w="6350"><a:solidFill><a:schemeClr val="dk1"><a:alpha val="25000"/></a:schemeClr></a:solidFill></a:lnR>
                  <a:lnT w="6350"><a:solidFill><a:schemeClr val="dk1"><a:alpha val="25000"/></a:schemeClr></a:solidFill></a:lnT>
                  <a:lnB w="6350"><a:solidFill><a:schemeClr val="dk1"><a:alpha val="25000"/></a:schemeClr></a:solidFill></a:lnB>
                </a:tcPr>
              </a:tc>"#,
                        sz = font_sz(12.0),
                        content = escape_xml(cell)
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            format!(
                r#"            <a:tr h="{row_height}">
{cells}
            </a:tr>"#
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        r#"      <p:graphicFrame>
        <p:nvGraphicFramePr>
          <p:cNvPr id="{id}" name="Table {id}"/>
          <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
          <p:nvPr/>
        </p:nvGraphicFramePr>
        <p:xfrm>
          <a:off x="{ox}" y="{oy}"/>
          <a:ext cx="{cx}" cy="{table_height}"/>
        </p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              <a:tblPr firstRow="1" bandRow="1"/>
              <a:tblGrid>
{grid_cols}
              </a:tblGrid>
{table_rows}
            </a:tbl>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>"#,
        ox = emu(x),
        oy = emu(y),
        cx = emu(w)
    )
}

pub(super) fn build_content_shape(shape_id: &mut i64, item: &Value, y_pos: f64) -> (String, f64) {
    match item.get("type").and_then(Value::as_str) {
        Some("text") => {
            let text = item.get("text").and_then(Value::as_str).unwrap_or("");
            let font_size = item.get("fontSize").and_then(Value::as_f64).unwrap_or(14.0);
            let bold = item.get("bold").and_then(Value::as_bool).unwrap_or(false);
            (
                build_text_shape(
                    shape_id,
                    text,
                    ShapeFrame {
                        x: 0.5,
                        y: y_pos,
                        w: 9.0,
                        h: 0.6,
                    },
                    TextStyle {
                        font_size,
                        bold,
                        is_title: false,
                    },
                ),
                0.7,
            )
        }
        Some("bullets") => {
            let items = string_array(item.get("items"));
            let height = items.len() as f64 * 0.4 + 0.2;
            (
                build_bullet_shape(shape_id, &items, 0.5, y_pos, 9.0, height, 14.0),
                items.len() as f64 * 0.4 + 0.3,
            )
        }
        Some("table") => {
            let rows = rows_of(item.get("rows").unwrap_or(&Value::Null));
            if rows.is_empty() {
                (String::new(), 0.0)
            } else {
                (
                    build_table_shape(shape_id, &rows, 0.5, y_pos, 9.0),
                    rows.len() as f64 * 0.4 + 0.3,
                )
            }
        }
        _ => (String::new(), 0.0),
    }
}

pub(super) fn build_slide_xml(slide: &Value) -> String {
    let mut shape_id = 2i64;
    let mut shapes: Vec<String> = Vec::new();
    let mut y_pos = 0.5f64;

    if let Some(title) = slide
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        shapes.push(build_text_shape(
            &mut shape_id,
            title,
            ShapeFrame {
                x: 0.5,
                y: y_pos,
                w: 9.0,
                h: 0.8,
            },
            TextStyle {
                font_size: 24.0,
                bold: true,
                is_title: true,
            },
        ));
        y_pos += 1.0;
    }

    if let Some(content) = slide.get("content").and_then(Value::as_array) {
        for item in content {
            let (xml, height) = build_content_shape(&mut shape_id, item, y_pos);
            if !xml.is_empty() {
                shapes.push(xml);
            }
            y_pos += height;
        }
    }

    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr/>
{shapes}
    </p:spTree>
  </p:cSld>
</p:sld>"#,
        shapes = shapes.join("\n")
    )
}
