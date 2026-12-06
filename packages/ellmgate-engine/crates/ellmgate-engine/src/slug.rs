pub(crate) const TONES: &[&str] = &[
    "amber", "ashen", "autumn", "coastal", "copper", "coral", "dawn", "dusky", "dusty", "ember",
    "frosty", "golden", "granite", "hazel", "ivory", "jade", "lunar", "mellow", "mossy", "ochre",
    "opal", "pebbled", "rainy", "rusty", "saffron", "salty", "sandy", "scarlet", "silver", "slate",
    "smoky", "stormy", "tawny", "umber", "velvet", "windy", "wintry",
];

pub(crate) const LANDMARKS: &[&str] = &[
    "banksia",
    "billabong",
    "boab",
    "brolga",
    "bushland",
    "cockatoo",
    "coolabah",
    "creek",
    "currawong",
    "dingo",
    "dune",
    "echidna",
    "emu",
    "galah",
    "gecko",
    "gorge",
    "gumtree",
    "headland",
    "jacaranda",
    "jarrah",
    "kelpie",
    "kestrel",
    "koala",
    "kookaburra",
    "lorikeet",
    "lyrebird",
    "magpie",
    "mallee",
    "mangrove",
    "numbat",
    "outback",
    "paperbark",
    "pelican",
    "platypus",
    "possum",
    "quokka",
    "reef",
    "saltbush",
    "sandstone",
    "wallaby",
    "waratah",
    "wattle",
    "wombat",
];

fn draw(words: &'static [&'static str]) -> &'static str {
    let mut bytes = [0u8; 8];
    crate::id_mint::fill_unique(&mut bytes);
    let position = u64::from_le_bytes(bytes) % words.len().max(1) as u64;
    words
        .get(usize::try_from(position).unwrap_or(0))
        .copied()
        .unwrap_or("site")
}

pub fn create() -> String {
    [draw(TONES), draw(LANDMARKS)].join("-")
}

#[cfg(test)]
pub(crate) fn is_generated(candidate: &str) -> bool {
    candidate
        .split_once('-')
        .is_some_and(|(tone, landmark)| TONES.contains(&tone) && LANDMARKS.contains(&landmark))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted_and_unique(words: &[&str]) -> bool {
        words.windows(2).all(|pair| pair[0] < pair[1])
    }

    #[test]
    fn word_lists_are_sorted_lowercase_and_free_of_duplicates() {
        for words in [TONES, LANDMARKS] {
            assert!(sorted_and_unique(words));
            assert!(
                words
                    .iter()
                    .all(|word| !word.is_empty() && word.chars().all(|c| c.is_ascii_lowercase()))
            );
        }
    }

    #[test]
    fn no_word_appears_in_both_lists() {
        assert!(TONES.iter().all(|tone| !LANDMARKS.contains(tone)));
    }

    #[test]
    fn created_slugs_join_one_tone_and_one_landmark() {
        for _ in 0..64 {
            let slug = create();
            assert!(is_generated(&slug), "{slug}");
            assert_eq!(slug.matches('-').count(), 1);
        }
    }

    #[test]
    fn foreign_shapes_are_not_mistaken_for_generated_slugs() {
        assert!(!is_generated("amber"));
        assert!(!is_generated("wombat-amber"));
        assert!(!is_generated("amber-wombat-extra"));
        assert!(!is_generated(""));
    }
}
