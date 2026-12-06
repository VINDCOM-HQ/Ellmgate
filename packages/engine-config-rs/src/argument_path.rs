const SEPARATOR: char = '/';
const ALTERNATE_SEPARATOR: char = '\\';
const CURRENT: &str = ".";
const PARENT: &str = "..";
const SCHEME_DELIMITER: &str = "://";
const ESCAPE: u8 = b'%';
const DECODE_ROUNDS: usize = 8;
const DRIVE_ROOT_LENGTH: usize = 3;

fn hex_value(symbol: u8) -> Option<u8> {
    char::from(symbol)
        .to_digit(16)
        .and_then(|digit| u8::try_from(digit).ok())
}

fn escape_at(bytes: &[u8], index: usize) -> Option<u8> {
    if bytes.get(index) != Some(&ESCAPE) {
        return None;
    }
    let high = hex_value(*bytes.get(index + 1)?)?;
    let low = hex_value(*bytes.get(index + 2)?)?;
    Some(high * 16 + low)
}

#[must_use]
pub fn percent_decoded_once(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match escape_at(bytes, index) {
            Some(symbol) => {
                decoded.push(symbol);
                index += 3;
            }
            None => {
                decoded.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn percent_decoded(text: &str) -> String {
    let settled = (0..DECODE_ROUNDS).try_fold(text.to_string(), |current, _| {
        let next = percent_decoded_once(&current);
        if next == current {
            Err(current)
        } else {
            Ok(next)
        }
    });
    match settled {
        Ok(text) | Err(text) => text,
    }
}

fn is_path_like(text: &str) -> bool {
    text.contains([SEPARATOR, ALTERNATE_SEPARATOR]) || text == CURRENT || text == PARENT
}

fn is_scheme(text: &str) -> bool {
    let mut symbols = text.chars();
    symbols
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic())
        && symbols.all(|symbol| symbol.is_ascii_alphanumeric() || matches!(symbol, '+' | '-' | '.'))
}

fn has_drive_root(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= DRIVE_ROOT_LENGTH
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && bytes[2] == b'/'
}

fn root_length(path: &str) -> usize {
    if let Some((scheme, rest)) = path.split_once(SCHEME_DELIMITER)
        && is_scheme(scheme)
    {
        let authority = rest.find(SEPARATOR).unwrap_or(rest.len());
        return scheme.len() + SCHEME_DELIMITER.len() + authority;
    }
    if has_drive_root(path) {
        return DRIVE_ROOT_LENGTH;
    }
    path.len() - path.trim_start_matches(SEPARATOR).len()
}

fn resolved_segments(rest: &str, rooted: bool) -> Vec<&str> {
    rest.split(SEPARATOR)
        .fold(Vec::new(), |mut kept: Vec<&str>, segment| {
            match segment {
                "" | CURRENT => {}
                PARENT => match kept.last() {
                    Some(last) if *last != PARENT => {
                        kept.pop();
                    }
                    _ if rooted => {}
                    _ => kept.push(PARENT),
                },
                other => kept.push(other),
            }
            kept
        })
}

fn joined(root: &str, body: &str, trailing: bool) -> String {
    let between = if !root.is_empty() && !root.ends_with(SEPARATOR) && !body.is_empty() {
        "/"
    } else {
        ""
    };
    let end = if trailing { "/" } else { "" };
    format!("{root}{between}{body}{end}")
}

fn resolved(path: &str) -> String {
    let unified = path.replace(ALTERNATE_SEPARATOR, "/");
    let (root, rest) = unified.split_at(root_length(&unified));
    let segments = resolved_segments(rest, !root.is_empty());
    if root.is_empty() && segments.is_empty() {
        return CURRENT.to_string();
    }
    let trailing = rest.ends_with(SEPARATOR) && !segments.is_empty();
    joined(root, &segments.join("/"), trailing)
}

#[must_use]
pub fn resolved_path_value(value: &str) -> Option<String> {
    let decoded = percent_decoded(value);
    is_path_like(&decoded).then(|| resolved(&decoded))
}
