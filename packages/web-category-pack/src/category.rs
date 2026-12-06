pub const CATEGORY_IDS: [&str; 9] = [
    "adult",
    "gambling",
    "social-media",
    "professional-networking",
    "malware",
    "piracy",
    "extremism",
    "drugs",
    "weapons",
];

pub const THREAT_FEED_CATEGORY: &str = "threat-feed";

const LABELS: [(&str, &str, bool); 9] = [
    ("adult", "Adult content", false),
    ("gambling", "Gambling", false),
    ("social-media", "Social media", false),
    ("professional-networking", "Professional networking", false),
    ("malware", "Malware and phishing (baseline)", false),
    ("piracy", "Piracy and torrents", true),
    ("extremism", "Extremist and hate sites (limited)", true),
    ("drugs", "Illegal drug marketplaces (limited)", true),
    ("weapons", "Firearms retail (limited)", true),
];

pub fn normalise_category_id(value: &str) -> Option<&'static str> {
    let lowered = value.trim().to_ascii_lowercase();
    CATEGORY_IDS.iter().copied().find(|id| *id == lowered)
}

pub fn normalise_category_ids<I, S>(values: I) -> Vec<&'static str>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let wanted: Vec<&'static str> = values
        .into_iter()
        .filter_map(|value| normalise_category_id(value.as_ref()))
        .collect();
    CATEGORY_IDS
        .iter()
        .copied()
        .filter(|id| wanted.contains(id))
        .collect()
}

pub fn category_label(id: &str) -> Option<&'static str> {
    LABELS
        .iter()
        .find(|(candidate, _, _)| *candidate == id)
        .map(|(_, label, _)| *label)
}

pub fn is_limited(id: &str) -> bool {
    LABELS
        .iter()
        .any(|(candidate, _, limited)| *candidate == id && *limited)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_normalise_case_and_reject_unknown_names() {
        assert_eq!(normalise_category_id("torrents"), None);
        assert_eq!(normalise_category_id("hate-speech"), None);
        assert_eq!(normalise_category_id(" Piracy "), Some("piracy"));
        assert_eq!(normalise_category_id("adult"), Some("adult"));
        assert_eq!(normalise_category_id("news"), None);
    }

    #[test]
    fn id_lists_are_deduplicated_in_canonical_order() {
        assert_eq!(
            normalise_category_ids(["weapons", "Piracy", "piracy", "adult", "bogus"]),
            vec!["adult", "piracy", "weapons"]
        );
    }

    #[test]
    fn labels_and_limited_flags_match_the_contract() {
        assert_eq!(category_label("adult"), Some("Adult content"));
        assert!(is_limited("drugs"));
        assert!(!is_limited("malware"));
        assert_eq!(category_label("threat-feed"), None);
    }
}
