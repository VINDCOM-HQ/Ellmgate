use serde_json::{Map, Value, json};

use super::*;

struct EchoSections {
    key: &'static str,
}

impl ExtensionSectionHooks for EchoSections {
    fn runtime_sections(&self, extensions: &Extensions) -> Vec<ExtensionSection> {
        let value = serde_json::to_value(extensions).unwrap_or(Value::Null);
        vec![ExtensionSection {
            key: self.key,
            value,
        }]
    }
}

fn applied(managed: &Value, hooks: &dyn ExtensionSectionHooks) -> Map<String, Value> {
    let mut result = Map::new();
    apply_with(&mut result, managed, hooks);
    result
}

#[test]
fn the_community_hooks_contribute_no_section() {
    let managed = json!({ "extensions": {} });
    assert!(applied(&managed, &CommunityExtensionSections).is_empty());
    assert!(
        CommunityExtensionSections
            .runtime_sections(&Extensions::default())
            .is_empty()
    );
}

#[test]
fn an_uninstalled_process_uses_the_community_hooks() {
    let installed: *const dyn ExtensionSectionHooks = hooks();
    let community: *const dyn ExtensionSectionHooks = &COMMUNITY;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn a_contributed_section_reaches_the_runtime_config_under_its_own_key() {
    let managed = json!({ "extensions": {} });
    let result = applied(&managed, &EchoSections { key: "orgSearch" });
    assert_eq!(result.get("orgSearch"), Some(&json!({})));
}

#[test]
fn the_hooks_read_the_typed_extensions_of_the_signed_cache() {
    assert_eq!(managed_extensions(&json!({})), Extensions::default());
    assert_eq!(
        managed_extensions(&json!({ "extensions": {} })),
        Extensions::default()
    );
}

#[test]
fn a_named_extension_section_reaches_the_hooks_unchanged() {
    let managed = json!({ "extensions": { "exampleExtension": { "enabled": true } } });
    let extensions = managed_extensions(&managed);
    assert_eq!(
        extensions.section("exampleExtension"),
        json!({ "enabled": true }).as_object()
    );
    let result = applied(&managed, &EchoSections { key: "orgSearch" });
    assert_eq!(
        result.get("orgSearch"),
        Some(&json!({ "exampleExtension": { "enabled": true } }))
    );
}

#[test]
fn extensions_that_do_not_match_the_schema_are_not_applied() {
    for extensions in [
        json!({ "Bad-Name": { "enabled": true } }),
        json!({ "exampleExtension": true }),
        json!({ "exampleExtension": ["enabled"] }),
        json!({ "shadowAiCatalogue": "latest" }),
    ] {
        let managed = json!({ "extensions": extensions });
        assert_eq!(managed_extensions(&managed), Extensions::default());
        let result = applied(&managed, &EchoSections { key: "orgSearch" });
        assert_eq!(result.get("orgSearch"), Some(&json!({})));
    }
}

#[test]
fn a_section_may_not_replace_a_community_key() {
    let managed = json!({ "extensions": {}, "enabled_providers": ["openai"] });
    for key in ["permission", "security", "extensions", "enabled_providers"] {
        assert!(
            applied(&managed, &EchoSections { key }).is_empty(),
            "{key} was replaced"
        );
    }
}
