mod provider_listing_tests {
    use crate::admin::ConsoleChatProvider;

    fn provider(id: &str, auth_type: serde_json::Value) -> ConsoleChatProvider {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": id,
            "models": {},
            "defaultModelId": "m",
            "authType": auth_type,
        }))
        .expect("provider")
    }

    #[test]
    fn a_retired_auth_type_is_refused() {
        for retired in ["oauth", "device_code"] {
            assert!(
                serde_json::from_value::<ConsoleChatProvider>(serde_json::json!({
                    "id": "anthropic",
                    "name": "Anthropic",
                    "models": {},
                    "defaultModelId": "m",
                    "authType": retired,
                }))
                .is_err(),
                "{retired}"
            );
        }
    }

    #[test]
    fn a_listed_provider_carries_only_its_own_fields() {
        let listed = provider("openai", serde_json::json!("api_key")).into_listed();
        let wire = serde_json::to_value(listed).expect("encode");
        assert_eq!(wire["defaultModelId"], "m");
        assert_eq!(wire["authType"], "api_key");
        assert!(wire.get("userConnected").is_none());
    }
}

mod route_contract_tests {
    const SOURCE: &str = include_str!("models.rs");
    const ROUTER: &str = include_str!("mod.rs");

    #[test]
    fn the_openai_list_is_reached_by_path_and_never_by_credential() {
        assert!(
            ROUTER.contains(r#".route("/v1/models", get(models::list_models))"#),
            "/v1/models must serve the OpenAI shape"
        );
        assert!(
            ROUTER.contains(r#".route("/api/v1/providers", get(models::list_providers))"#),
            "the native shape must have its own path"
        );
    }

    #[test]
    fn neither_models_handler_branches_on_who_is_asking() {
        let start = SOURCE
            .find("pub async fn list_models(")
            .expect("list_models");
        let end = SOURCE.find("pub async fn get_model(").expect("get_model");
        let models_surface = &SOURCE[start..end];
        assert!(
            !models_surface.contains("is_integration"),
            "the model routes must not vary their response shape by credential type"
        );
        assert!(
            !models_surface.contains("x-ellmgate-compat"),
            "the model routes must not vary their response shape by compat header"
        );
    }

    #[test]
    fn the_native_listing_does_not_fall_back_to_the_openai_shape() {
        let start = SOURCE
            .find("async fn list_providers_inner(")
            .expect("list_providers_inner");
        let body = &SOURCE[start..];
        let end = body.find("\n}\n").unwrap_or(body.len());
        assert!(
            !body[..end].contains("openai_models_list"),
            "the native handler must return the native shape only"
        );
    }
}
