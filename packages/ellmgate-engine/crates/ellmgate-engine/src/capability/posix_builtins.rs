use super::super::Capability;
use super::super::analysis::Analysis;
use super::super::words::Word;

const ARITHMETIC_OPERATORS: &[&str] = &["-eq", "-ne", "-lt", "-le", "-gt", "-ge"];
const NAME_OPERATORS: &[&str] = &["-v", "-R"];

fn evaluates_subscript(word: &Word) -> bool {
    word.text.contains('[') && (word.text.contains('$') || word.text.contains('`'))
}

fn unsafe_name(word: &Word) -> bool {
    let name = word.text.split('=').next().unwrap_or_default();
    word.dynamic && name.contains(['$', '`']) || name.contains('[') || evaluates_subscript(word)
}

fn short_cluster(word: &Word) -> Option<&str> {
    let text = word.text.as_str();
    let rest = text.strip_prefix('-').or_else(|| text.strip_prefix('+'))?;
    (!rest.is_empty() && !rest.starts_with('-')).then_some(rest)
}

fn cluster_has(words: &[Word], letters: &[char]) -> bool {
    words
        .iter()
        .filter_map(short_cluster)
        .any(|cluster| cluster.contains(letters))
}

fn operands(words: &[Word]) -> impl Iterator<Item = &Word> {
    words.iter().filter(|word| short_cluster(word).is_none())
}

fn value_after(words: &[Word], flag: char) -> Option<&Word> {
    words.iter().enumerate().find_map(|(index, word)| {
        let cluster = short_cluster(word)?;
        let position = cluster.find(flag)?;
        let attached = &cluster[position + 1..];
        if attached.is_empty() {
            words.get(index + 1)
        } else {
            Some(word)
        }
    })
}

fn test_names(words: &[Word]) -> bool {
    words.windows(2).any(|pair| {
        !pair[0].quoted
            && NAME_OPERATORS.contains(&pair[0].text.as_str())
            && (pair[1].dynamic || pair[1].text.contains('['))
    }) || words
        .last()
        .is_some_and(|last| NAME_OPERATORS.contains(&last.text.as_str()))
}

fn double_bracket(words: &[Word]) -> bool {
    words.iter().any(|word| {
        ARITHMETIC_OPERATORS.contains(&word.text.as_str())
            || NAME_OPERATORS.contains(&word.text.as_str())
    })
}

fn evaluates_code(name: &str, args: &[Word]) -> bool {
    match name {
        "let" => true,
        "[[" => double_bracket(args),
        "test" | "[" => test_names(args),
        "read" => {
            operands(args).any(unsafe_name) || value_after(args, 'a').is_some_and(unsafe_name)
        }
        "mapfile" | "readarray" => cluster_has(args, &['C']) || operands(args).any(unsafe_name),
        "printf" => value_after(args, 'v').is_some_and(unsafe_name),
        "wait" => value_after(args, 'p').is_some_and(unsafe_name),
        "getopts" => operands(args).nth(1).is_some_and(unsafe_name),
        "unset" => operands(args).any(unsafe_name),
        "declare" | "typeset" | "local" | "export" | "readonly" => {
            cluster_has(args, &['i', 'n']) || operands(args).any(unsafe_name)
        }
        _ => false,
    }
}

pub(super) fn check(words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first().filter(|first| !first.quoted) else {
        return;
    };
    let args = &words[1..];
    if evaluates_code(&first.text, args) {
        analysis.add(Capability::ArbitraryCode);
        analysis.cannot_understand();
        analysis.refuse_read_only(format!("{} evaluates code", first.text));
    }
}
