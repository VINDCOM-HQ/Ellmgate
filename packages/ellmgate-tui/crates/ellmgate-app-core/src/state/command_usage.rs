const LISTED_POSITIONS: usize = 9;

pub(crate) fn argument_usage(hints: &[String]) -> String {
    let last = hints
        .iter()
        .filter_map(|hint| hint.strip_prefix('$')?.parse::<usize>().ok())
        .filter(|position| *position > 0)
        .max()
        .unwrap_or(0);
    if last > LISTED_POSITIONS {
        return format!(" <arg1> … <arg{last}…>");
    }
    if last > 0 {
        let words: Vec<String> = (1..=last)
            .map(|position| {
                if position == last {
                    format!("<arg{position}…>")
                } else {
                    format!("<arg{position}>")
                }
            })
            .collect();
        return format!(" {}", words.join(" "));
    }
    if hints.iter().any(|hint| hint == "$ARGUMENTS") {
        return String::from(" <text>");
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::argument_usage;

    fn hints(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn shows_text_for_a_whole_line_command() {
        assert_eq!(argument_usage(&hints(&["$ARGUMENTS"])), " <text>");
    }

    #[test]
    fn numbers_each_word_and_marks_the_last_as_taking_the_rest() {
        assert_eq!(
            argument_usage(&hints(&["$1", "$3", "$2"])),
            " <arg1> <arg2> <arg3…>"
        );
        assert_eq!(
            argument_usage(&hints(&["$2", "$ARGUMENTS"])),
            " <arg1> <arg2…>"
        );
    }

    #[test]
    fn keeps_high_or_huge_numbers_short() {
        assert_eq!(argument_usage(&hints(&["$12"])), " <arg1> … <arg12…>");
        assert_eq!(
            argument_usage(&hints(&["$4000000000"])),
            " <arg1> … <arg4000000000…>"
        );
        assert_eq!(argument_usage(&hints(&["$99999999999999999999"])), "");
    }

    #[test]
    fn shows_nothing_without_placeholders() {
        assert_eq!(argument_usage(&[]), "");
        assert_eq!(argument_usage(&hints(&["$0"])), "");
    }
}
