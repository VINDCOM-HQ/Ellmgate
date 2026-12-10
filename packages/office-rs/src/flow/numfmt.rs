fn group_thousands(digits: &str) -> String {
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let count = digits.chars().count();
    for (index, ch) in digits.chars().enumerate() {
        if index > 0 && (count - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

pub(crate) fn format_number(value: f64, pattern: Option<&str>) -> String {
    let Some(pattern) = pattern.map(str::trim).filter(|pattern| !pattern.is_empty()) else {
        return plain(value);
    };
    let section = pattern.split(';').next().unwrap_or(pattern);
    let percent = section.contains('%');
    let scaled = if percent { value * 100.0 } else { value };
    let decimals = section
        .split_once('.')
        .map(|(_, tail)| {
            tail.chars()
                .take_while(|ch| *ch == '0' || *ch == '#')
                .count()
        })
        .unwrap_or(0);
    let grouped = section.contains(',');
    let prefix: String = section
        .chars()
        .take_while(|ch| !matches!(ch, '#' | '0' | ',' | '.'))
        .filter(|ch| !matches!(ch, '"' | '\\' | '_' | '*' | ' '))
        .collect();
    let suffix: String = section
        .chars()
        .rev()
        .take_while(|ch| !matches!(ch, '#' | '0' | ',' | '.'))
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .filter(|ch| !matches!(ch, '"' | '\\' | '_' | '*'))
        .collect();
    let fixed = format!("{:.*}", decimals, scaled.abs());
    let (whole, fraction) = fixed.split_once('.').unwrap_or((fixed.as_str(), ""));
    let whole = if grouped {
        group_thousands(whole)
    } else {
        whole.to_string()
    };
    let body = if fraction.is_empty() {
        whole
    } else {
        format!("{whole}.{fraction}")
    };
    let sign = if scaled < 0.0 && fixed.chars().any(|ch| ch.is_ascii_digit() && ch != '0') {
        "-"
    } else {
        ""
    };
    format!("{sign}{prefix}{body}{suffix}")
}

fn plain(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{value:.0}")
    } else {
        format!("{value}")
    }
}

#[cfg(test)]
mod tests {
    use super::format_number;

    #[test]
    fn patterns_cover_grouping_decimals_percent_and_currency() {
        assert_eq!(format_number(1190.4, Some("#,##0")), "1,190");
        assert_eq!(format_number(1234567.891, Some("#,##0.00")), "1,234,567.89");
        assert_eq!(format_number(0.0452, Some("0.0%")), "4.5%");
        assert_eq!(format_number(-2500.0, Some("$#,##0")), "-$2,500");
        assert_eq!(format_number(3.0, Some("0.0x")), "3.0x");
        assert_eq!(format_number(12.0, None), "12");
        assert_eq!(format_number(0.25, None), "0.25");
        assert_eq!(format_number(-0.001, Some("0.0")), "0.0");
    }
}
