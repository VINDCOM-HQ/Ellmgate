use unicode_normalization::UnicodeNormalization;

const BEGIN_MARKER: &str = "*** Begin Patch";
const END_MARKER: &str = "*** End Patch";
const CREATE_HEADER: &str = "*** Add File:";
const REMOVE_HEADER: &str = "*** Delete File:";
const MODIFY_HEADER: &str = "*** Update File:";
const RENAME_HEADER: &str = "*** Move to:";
const FILE_END_MARKER: &str = "*** End of File";
const SECTION_LEAD: &str = "***";
const ANCHOR_LEAD: &str = "@@";
const FOLDED_SYMBOL: char = '\u{1A}';

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LineEdit {
    pub anchor: Option<String>,
    pub before: Vec<String>,
    pub after: Vec<String>,
    pub at_file_end: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileOp {
    Create {
        path: String,
        text: String,
    },
    Remove {
        path: String,
    },
    Modify {
        path: String,
        rename_to: Option<String>,
        edits: Vec<LineEdit>,
    },
}

impl FileOp {
    pub fn touched_paths(&self) -> Vec<&str> {
        match self {
            FileOp::Create { path, .. } | FileOp::Remove { path } => vec![path.as_str()],
            FileOp::Modify {
                path, rename_to, ..
            } => std::iter::once(path.as_str())
                .chain(rename_to.as_deref())
                .collect(),
        }
    }
}

fn unwrap_heredoc(text: &str) -> &str {
    let Some((opener, rest)) = text.split_once('\n') else {
        return text;
    };
    let opener = opener.trim();
    let redirect = opener
        .strip_prefix("cat")
        .map(str::trim_start)
        .unwrap_or(opener);
    let Some(spec) = redirect.strip_prefix("<<") else {
        return text;
    };
    let delimiter = spec
        .trim_start_matches('-')
        .trim()
        .trim_matches(|c| c == '\'' || c == '"');
    if delimiter.is_empty() {
        return text;
    }
    match rest.rsplit_once('\n') {
        Some((body, closer)) if closer.trim() == delimiter => body,
        _ => text,
    }
}

fn patch_body<'a>(lines: &'a [&'a str]) -> Result<&'a [&'a str], String> {
    let missing =
        || format!("the patch text must open with '{BEGIN_MARKER}' and close with '{END_MARKER}'");
    let begin = lines
        .iter()
        .position(|line| line.trim() == BEGIN_MARKER)
        .ok_or_else(missing)?;
    let length = lines[begin + 1..]
        .iter()
        .position(|line| line.trim() == END_MARKER)
        .ok_or_else(missing)?;
    Ok(&lines[begin + 1..begin + 1 + length])
}

fn header_path(line: &str, header: &str) -> Option<String> {
    line.strip_prefix(header)
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(str::to_string)
}

fn split_section<'a>(
    lines: &'a [&'a str],
    keeps: fn(&str) -> bool,
) -> (&'a [&'a str], &'a [&'a str]) {
    let stop = lines
        .iter()
        .position(|line| !keeps(line))
        .unwrap_or(lines.len());
    lines.split_at(stop)
}

fn is_create_body(line: &str) -> bool {
    !line.starts_with(SECTION_LEAD)
}

fn is_modify_body(line: &str) -> bool {
    !line.starts_with(SECTION_LEAD) || line.trim() == FILE_END_MARKER
}

fn created_text(lines: &[&str]) -> String {
    lines
        .iter()
        .filter_map(|line| line.strip_prefix('+'))
        .flat_map(|line| [line, "\n"])
        .collect()
}

#[derive(Default)]
struct EditBuilder {
    edit: LineEdit,
    pending_blanks: usize,
}

impl EditBuilder {
    fn anchored(anchor: &str) -> Self {
        let anchor = anchor.trim();
        Self {
            edit: LineEdit {
                anchor: (!anchor.is_empty()).then(|| anchor.to_string()),
                ..LineEdit::default()
            },
            pending_blanks: 0,
        }
    }

    fn commit_blanks(&mut self) {
        for _ in 0..self.pending_blanks {
            self.edit.before.push(String::new());
            self.edit.after.push(String::new());
        }
        self.pending_blanks = 0;
    }

    fn take_line(&mut self, line: &str) {
        let mut chars = line.chars();
        let marker = chars.next();
        let rest = chars.as_str().to_string();
        match marker {
            None => self.pending_blanks += 1,
            Some(' ') => {
                self.commit_blanks();
                self.edit.before.push(rest.clone());
                self.edit.after.push(rest);
            }
            Some('-') => {
                self.commit_blanks();
                self.edit.before.push(rest);
            }
            Some('+') => {
                self.commit_blanks();
                self.edit.after.push(rest);
            }
            Some(_) => {}
        }
    }

    fn finish(self) -> Option<LineEdit> {
        let edit = self.edit;
        (!edit.before.is_empty() || !edit.after.is_empty()).then_some(edit)
    }
}

fn parse_edits(lines: &[&str]) -> Vec<LineEdit> {
    let mut edits = Vec::new();
    let mut current: Option<EditBuilder> = None;
    for line in lines {
        if let Some(anchor) = line.strip_prefix(ANCHOR_LEAD) {
            edits.extend(current.take().and_then(EditBuilder::finish));
            current = Some(EditBuilder::anchored(anchor));
        } else if line.trim() == FILE_END_MARKER {
            let mut builder = current.take().unwrap_or_default();
            builder.edit.at_file_end = true;
            edits.extend(builder.finish());
        } else {
            current
                .get_or_insert_with(EditBuilder::default)
                .take_line(line);
        }
    }
    edits.extend(current.and_then(EditBuilder::finish));
    edits
}

fn modify_op(path: String, lines: &[&str]) -> (FileOp, usize) {
    let rename_to = lines
        .first()
        .and_then(|line| header_path(line, RENAME_HEADER));
    let skip = usize::from(rename_to.is_some());
    let (body, _) = split_section(&lines[skip..], is_modify_body);
    let op = FileOp::Modify {
        path,
        rename_to,
        edits: parse_edits(body),
    };
    (op, skip + body.len())
}

pub fn parse_document(input: &str) -> Result<Vec<FileOp>, String> {
    let text = unwrap_heredoc(input.trim());
    let lines: Vec<&str> = text.lines().collect();
    let body = patch_body(&lines)?;
    let mut ops = Vec::new();
    let mut index = 0;
    while index < body.len() {
        let line = body[index];
        index += 1;
        if let Some(path) = header_path(line, CREATE_HEADER) {
            let (content, _) = split_section(&body[index..], is_create_body);
            ops.push(FileOp::Create {
                path,
                text: created_text(content),
            });
            index += content.len();
        } else if let Some(path) = header_path(line, REMOVE_HEADER) {
            ops.push(FileOp::Remove { path });
        } else if let Some(path) = header_path(line, MODIFY_HEADER) {
            let (op, consumed) = modify_op(path, &body[index..]);
            ops.push(op);
            index += consumed;
        }
    }
    Ok(ops)
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Closeness {
    Identical,
    Spacing,
    Typography,
}

fn squeeze_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn fold_typography(text: &str) -> String {
    let folded: String = text
        .nfkc()
        .map(|c| {
            let lookalike = matches!(c, '\'' | '"' | '`' | '-')
                || (!c.is_ascii() && !c.is_alphanumeric() && !c.is_whitespace());
            if lookalike { FOLDED_SYMBOL } else { c }
        })
        .collect();
    squeeze_spaces(&folded)
}

fn closeness(actual: &str, wanted: &str) -> Option<Closeness> {
    if actual == wanted {
        Some(Closeness::Identical)
    } else if squeeze_spaces(actual) == squeeze_spaces(wanted) {
        Some(Closeness::Spacing)
    } else if fold_typography(actual) == fold_typography(wanted) {
        Some(Closeness::Typography)
    } else {
        None
    }
}

fn window_closeness(window: &[&str], wanted: &[String]) -> Option<Closeness> {
    window
        .iter()
        .zip(wanted)
        .try_fold(Closeness::Identical, |worst, (actual, wanted)| {
            closeness(actual, wanted).map(|level| worst.max(level))
        })
}

fn locate(lines: &[&str], wanted: &[String], from: usize, prefer_end: bool) -> Option<usize> {
    if wanted.is_empty() || wanted.len() > lines.len() {
        return None;
    }
    let last_start = lines.len() - wanted.len();
    let mut best: Option<(Closeness, usize)> = None;
    for start in from..=last_start {
        let Some(level) = window_closeness(&lines[start..start + wanted.len()], wanted) else {
            continue;
        };
        let better = match best {
            None => true,
            Some((best_level, _)) => {
                level < best_level || (level == best_level && prefer_end && start == last_start)
            }
        };
        if better {
            best = Some((level, start));
        }
    }
    best.map(|(_, start)| start)
}

fn shared_blank_tail(edit: &LineEdit) -> usize {
    edit.before
        .iter()
        .rev()
        .zip(edit.after.iter().rev())
        .take_while(|(old, new)| old.trim().is_empty() && new.trim().is_empty())
        .count()
}

struct Splice {
    start: usize,
    remove: usize,
    insert: Vec<String>,
}

fn find_edit(lines: &[&str], edit: &LineEdit, from: usize) -> Option<Splice> {
    let tail = shared_blank_tail(edit);
    (0..=tail).find_map(|dropped| {
        let wanted = &edit.before[..edit.before.len() - dropped];
        locate(lines, wanted, from, edit.at_file_end).map(|start| Splice {
            start,
            remove: wanted.len(),
            insert: edit.after[..edit.after.len() - dropped].to_vec(),
        })
    })
}

fn plan_edit(lines: &[&str], path: &str, edit: &LineEdit, cursor: usize) -> Result<Splice, String> {
    let mut from = cursor;
    if let Some(anchor) = &edit.anchor {
        let found = locate(lines, std::slice::from_ref(anchor), from, false).ok_or_else(|| {
            format!(
                "{path}: no line matching the @@ anchor '{anchor}' appears at or after line {}",
                from + 1
            )
        })?;
        from = found + 1;
    }
    if edit.before.is_empty() {
        let start = if edit.anchor.is_some() {
            from
        } else {
            lines.len()
        };
        return Ok(Splice {
            start,
            remove: 0,
            insert: edit.after.clone(),
        });
    }
    find_edit(lines, edit, from).ok_or_else(|| {
        format!(
            "{path}: these lines were not found at or after line {}:\n{}",
            from + 1,
            edit.before.join("\n")
        )
    })
}

pub fn rewrite_text(original: &str, path: &str, edits: &[LineEdit]) -> Result<String, String> {
    let line_break = if original.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let lines: Vec<&str> = original.lines().collect();
    let mut splices = Vec::with_capacity(edits.len());
    let mut cursor = 0;
    for edit in edits {
        let splice = plan_edit(&lines, path, edit, cursor)?;
        if splice.remove > 0 || edit.anchor.is_some() {
            cursor = splice.start + splice.remove;
        }
        splices.push(splice);
    }
    splices.sort_by_key(|splice| splice.start);

    let mut output: Vec<&str> = Vec::with_capacity(lines.len());
    let mut next = 0;
    for splice in &splices {
        if splice.start < next {
            return Err(format!(
                "{path}: two edits in this patch change the same lines"
            ));
        }
        output.extend_from_slice(&lines[next..splice.start]);
        output.extend(splice.insert.iter().map(String::as_str));
        next = splice.start + splice.remove;
    }
    output.extend_from_slice(&lines[next..]);
    Ok(output.iter().flat_map(|line| [*line, line_break]).collect())
}

#[cfg(test)]
#[path = "patch_tests.rs"]
mod tests;
