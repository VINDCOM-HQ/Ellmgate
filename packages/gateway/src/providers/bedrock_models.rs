#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum InferenceGeo {
    Us,
    Eu,
    Apac,
    Japan,
    Australia,
}

impl InferenceGeo {
    fn profile_prefix(self) -> &'static str {
        match self {
            Self::Us => "us",
            Self::Eu => "eu",
            Self::Apac => "apac",
            Self::Japan => "jp",
            Self::Australia => "au",
        }
    }
}

pub(super) const PROFILE_ID_PREFIXES: &[&str] = &["global", "us", "eu", "apac", "jp", "au"];

pub(super) struct ProfileFamily {
    vendor: &'static str,
    name_starts_with: &'static str,
    geos: &'static [InferenceGeo],
}

pub(super) const PROFILE_FAMILIES: &[ProfileFamily] = {
    use InferenceGeo::{Apac, Australia, Eu, Japan, Us};
    &[
        ProfileFamily {
            vendor: "anthropic",
            name_starts_with: "claude-sonnet-4-5",
            geos: &[Us, Eu, Apac, Japan, Australia],
        },
        ProfileFamily {
            vendor: "anthropic",
            name_starts_with: "claude-haiku",
            geos: &[Us, Eu, Apac, Japan, Australia],
        },
        ProfileFamily {
            vendor: "anthropic",
            name_starts_with: "claude",
            geos: &[Us, Eu, Apac, Japan],
        },
        ProfileFamily {
            vendor: "amazon",
            name_starts_with: "nova-micro",
            geos: &[Us, Eu, Apac, Japan],
        },
        ProfileFamily {
            vendor: "amazon",
            name_starts_with: "nova-lite",
            geos: &[Us, Eu, Apac, Japan],
        },
        ProfileFamily {
            vendor: "amazon",
            name_starts_with: "nova-pro",
            geos: &[Us, Apac, Japan],
        },
        ProfileFamily {
            vendor: "amazon",
            name_starts_with: "nova-premier",
            geos: &[Us],
        },
        ProfileFamily {
            vendor: "amazon",
            name_starts_with: "nova-2",
            geos: &[Us],
        },
        ProfileFamily {
            vendor: "deepseek",
            name_starts_with: "",
            geos: &[Us],
        },
        ProfileFamily {
            vendor: "meta",
            name_starts_with: "llama3",
            geos: &[Eu],
        },
        ProfileFamily {
            vendor: "mistral",
            name_starts_with: "pixtral",
            geos: &[Eu],
        },
    ]
};

pub(super) fn candidate_geos(region: &str) -> &'static [InferenceGeo] {
    let mut parts = region.splitn(2, '-');
    let area = parts.next().unwrap_or_default();
    let rest = parts.next().unwrap_or_default();
    match (area, rest) {
        (_, "") => &[],
        ("us", rest) if rest.starts_with("gov-") => &[],
        ("us", _) => &[InferenceGeo::Us],
        ("eu", "central-2") => &[],
        ("eu", _) => &[InferenceGeo::Eu],
        ("ap", "southeast-2" | "southeast-4") => &[InferenceGeo::Australia, InferenceGeo::Apac],
        ("ap", "northeast-1") => &[InferenceGeo::Japan],
        ("ap", _) => &[InferenceGeo::Apac],
        _ => &[],
    }
}

pub(super) fn has_profile_prefix(model: &str) -> bool {
    model
        .split_once('.')
        .is_some_and(|(head, _)| PROFILE_ID_PREFIXES.contains(&head))
}

pub(super) fn family_geos(model: &str) -> &'static [InferenceGeo] {
    let Some((vendor, name)) = model.split_once('.') else {
        return &[];
    };
    PROFILE_FAMILIES
        .iter()
        .find(|family| family.vendor == vendor && name.starts_with(family.name_starts_with))
        .map_or(&[], |family| family.geos)
}

pub(super) fn resolve_bedrock_model_id(region: &str, model: &str) -> String {
    if has_profile_prefix(model) {
        return model.to_string();
    }
    let supported = family_geos(model);
    candidate_geos(region)
        .iter()
        .find(|geo| supported.contains(geo))
        .map_or_else(
            || model.to_string(),
            |geo| format!("{}.{model}", geo.profile_prefix()),
        )
}

pub(super) fn is_valid_aws_region(region: &str) -> bool {
    if region.is_empty() || region.len() > 40 {
        return false;
    }
    if region.starts_with('-') || region.ends_with('-') || region.contains("--") {
        return false;
    }
    region
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

#[cfg(test)]
#[path = "bedrock_models_tests.rs"]
mod tests;
