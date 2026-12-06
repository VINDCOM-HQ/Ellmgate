use super::*;
use crate::admin::{PersonaApp, PersonaInfo};
use crate::routes::mcp_oauth::test_support::CapturedLog;
use crate::test_support::fake_admin::FakeAdmin;

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::from_u128(
        0x0fbd_691c_9926_4688_91e0_7e63_077b_d286,
    ))
}

async fn assembled(
    admin: &FakeAdmin,
    persona: PersonaSelector<'_>,
) -> (Result<SystemContext>, String) {
    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::DEBUG)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);
    let result = assemble_system_context(admin, tenant(), persona).await;
    drop(guard);
    (result, captured.text())
}

fn texts(context: &SystemContext) -> Vec<String> {
    context
        .messages
        .iter()
        .map(|message| message.content.clone())
        .collect()
}

#[tokio::test]
async fn tenant_instructions_reach_the_system_context_and_are_logged_without_their_text() {
    let admin = FakeAdmin {
        instructions: vec!["SECRET RULE ONE".into(), "SECRET RULE TWO".into()],
        ..FakeAdmin::default()
    };
    let (result, log) = assembled(&admin, PersonaSelector::default_for(PersonaApp::Webui)).await;
    let context = result.expect("assembled");
    let policy = context.organisation_policy.clone().expect("policy");
    assert!(policy.starts_with("<organisation_policy>"), "{policy}");
    assert!(policy.contains("SECRET RULE ONE"), "{policy}");
    assert!(policy.contains("SECRET RULE TWO"), "{policy}");
    assert!(
        texts(&context)
            .iter()
            .all(|text| !text.contains("SECRET RULE")),
        "instructions travel as the policy block, not as separate messages"
    );
    assert!(log.contains("event=\"system_context\""), "{log}");
    assert!(log.contains("instruction_count=2"), "{log}");
    assert!(log.contains("instruction_bytes=30"), "{log}");
    assert!(log.contains("persona_applied=false"), "{log}");
    assert!(!log.contains("SECRET RULE"), "{log}");
}

#[tokio::test]
async fn a_persona_and_the_tenant_instructions_are_both_applied_and_logged() {
    let admin = FakeAdmin {
        instructions: vec!["Tenant rule.".into()],
        persona: Some(PersonaInfo {
            permission: Default::default(),
            description: None,
            mode: None,
            color: None,
            id: uuid::Uuid::from_u128(7),
            name: String::from("pirate"),
            system_prompt: String::from("PERSONA PROMPT TEXT"),
            enabled: true,
            hidden: false,
            model: None,
            model_strategy: Default::default(),
            routing_rules: Vec::new(),
        }),
        ..FakeAdmin::default()
    };
    let (result, log) = assembled(
        &admin,
        PersonaSelector {
            id: None,
            name: Some("pirate"),
            app: PersonaApp::Webui,
        },
    )
    .await;
    let context = result.expect("assembled");
    let messages = texts(&context);
    assert!(
        context
            .organisation_policy
            .as_deref()
            .is_some_and(|policy| policy.contains("Tenant rule.")),
        "{:?}",
        context.organisation_policy
    );
    assert!(
        messages.iter().any(|text| text == "PERSONA PROMPT TEXT"),
        "{messages:?}"
    );
    assert!(log.contains("instruction_count=1"), "{log}");
    assert!(log.contains("persona_applied=true"), "{log}");
    assert!(!log.contains("PERSONA PROMPT TEXT"), "{log}");
}

fn persona_named(name: &str, prompt: &str) -> PersonaInfo {
    PersonaInfo {
        permission: Default::default(),
        description: None,
        mode: None,
        color: None,
        id: uuid::Uuid::from_u128(11),
        name: name.to_string(),
        system_prompt: prompt.to_string(),
        enabled: true,
        hidden: false,
        model: None,
        model_strategy: Default::default(),
        routing_rules: Vec::new(),
    }
}

#[tokio::test]
async fn a_request_naming_no_persona_gets_the_tenant_default_for_its_app() {
    let admin = FakeAdmin {
        default_persona: Some(persona_named("researcher", "DEFAULT PERSONA PROMPT")),
        ..FakeAdmin::default()
    };
    let (result, log) = assembled(&admin, PersonaSelector::default_for(PersonaApp::Webui)).await;
    let context = result.expect("assembled");
    assert_eq!(context.persona_label, "researcher");
    assert!(
        texts(&context)
            .iter()
            .any(|text| text == "DEFAULT PERSONA PROMPT"),
        "{:?}",
        texts(&context)
    );
    assert_eq!(admin.default_persona_apps(), vec![PersonaApp::Webui]);
    assert!(log.contains("persona_applied=true"), "{log}");
    assert!(log.contains("persona_app=\"webui\""), "{log}");
}

#[tokio::test]
async fn a_blank_persona_name_still_resolves_the_default_persona() {
    let admin = FakeAdmin {
        default_persona: Some(persona_named("researcher", "DEFAULT PERSONA PROMPT")),
        ..FakeAdmin::default()
    };
    let selector = PersonaSelector {
        id: None,
        name: Some("   "),
        app: PersonaApp::Organisation,
    };
    let context = assembled(&admin, selector).await.0.expect("assembled");
    assert_eq!(context.persona_label, "researcher");
    assert_eq!(admin.default_persona_apps(), vec![PersonaApp::Organisation]);
}

#[tokio::test]
async fn an_engine_client_gets_a_resolved_persona_without_a_second_copy_of_its_prompt() {
    for app in [
        PersonaApp::Tui,
        PersonaApp::Desktop,
        PersonaApp::Vscode,
        PersonaApp::Bots,
    ] {
        let admin = FakeAdmin {
            default_persona: Some(persona_named("build", "ENGINE OWNED PROMPT")),
            ..FakeAdmin::default()
        };
        let (result, log) = assembled(&admin, PersonaSelector::default_for(app)).await;
        let context = result.expect("assembled");
        assert_eq!(context.persona_label, "build");
        assert!(
            texts(&context)
                .iter()
                .all(|text| text != "ENGINE OWNED PROMPT"),
            "{app:?}"
        );
        assert_eq!(admin.default_persona_apps(), vec![app]);
        assert!(log.contains("persona_applied=false"), "{log}");
    }
}

#[tokio::test]
async fn a_hidden_or_disabled_default_persona_refuses_the_turn() {
    for (enabled, hidden) in [(false, false), (true, true)] {
        let admin = FakeAdmin {
            default_persona: Some(PersonaInfo {
                permission: Default::default(),
                description: None,
                mode: None,
                color: None,
                enabled,
                hidden,
                ..persona_named("retired", "NEVER SENT")
            }),
            ..FakeAdmin::default()
        };
        let result = assembled(&admin, PersonaSelector::default_for(PersonaApp::Webui))
            .await
            .0;
        assert!(
            matches!(
                result,
                Err(GatewayError::Forbidden(ForbiddenReason::Persona))
            ),
            "{result:?}"
        );
    }
}

#[test]
fn the_persona_app_follows_the_declared_client_and_bot_delegation() {
    assert_eq!(
        PersonaApp::for_caller(Some("webui"), false),
        PersonaApp::Webui
    );
    assert_eq!(PersonaApp::for_caller(Some("tui"), false), PersonaApp::Tui);
    assert_eq!(
        PersonaApp::for_caller(Some("desktop"), false),
        PersonaApp::Desktop
    );
    assert_eq!(
        PersonaApp::for_caller(Some("vscode"), false),
        PersonaApp::Vscode
    );
    assert_eq!(
        PersonaApp::for_caller(Some("webui"), true),
        PersonaApp::Bots
    );
    assert_eq!(
        PersonaApp::for_caller(None, false),
        PersonaApp::Organisation
    );
    assert!(!PersonaApp::Webui.client_renders_persona());
    assert!(!PersonaApp::Organisation.client_renders_persona());
    assert_eq!(PersonaApp::Organisation.as_query(), "organisation");
}

fn caller(client_type: &str) -> AuthContext {
    AuthContext::for_test(
        tenant(),
        crate::ids::UserId::new(uuid::Uuid::from_u128(0x5e1f)),
    )
    .with_client_type(Some(client_type))
}

#[tokio::test]
async fn a_named_persona_is_used_as_given_without_asking_for_the_default() {
    let admin = FakeAdmin::default();
    let name = persona_name_for_caller(&admin, &caller("tui"), Some("  researcher  "))
        .await
        .expect("named persona");
    assert_eq!(name, "researcher");
    assert!(admin.default_persona_apps().is_empty());
}

#[tokio::test]
async fn no_persona_resolves_the_default_persona_for_the_callers_app() {
    for (client_type, app) in [
        ("tui", PersonaApp::Tui),
        ("desktop", PersonaApp::Desktop),
        ("vscode", PersonaApp::Vscode),
        ("webui", PersonaApp::Webui),
    ] {
        for named in [None, Some(""), Some("   ")] {
            let admin = FakeAdmin {
                default_persona: Some(persona_named("build", "")),
                ..FakeAdmin::default()
            };
            let name = persona_name_for_caller(&admin, &caller(client_type), named)
                .await
                .expect("default persona");
            assert_eq!(name, "build");
            assert_eq!(admin.default_persona_apps(), vec![app]);
        }
    }
}

#[tokio::test]
async fn a_hidden_or_disabled_default_persona_is_refused_for_a_caller_naming_none() {
    for (enabled, hidden) in [(false, false), (true, true)] {
        let admin = FakeAdmin {
            default_persona: Some(PersonaInfo {
                permission: Default::default(),
                description: None,
                mode: None,
                color: None,
                enabled,
                hidden,
                ..persona_named("build", "")
            }),
            ..FakeAdmin::default()
        };
        let refused = persona_name_for_caller(&admin, &caller("tui"), None).await;
        assert!(matches!(
            refused,
            Err(GatewayError::Forbidden(ForbiddenReason::Persona))
        ));
    }
}
