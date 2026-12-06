use super::*;

fn toast_text(app: &AppState) -> String {
    app.toast
        .as_ref()
        .map(|toast| toast.text.clone())
        .unwrap_or_default()
}

#[test]
fn the_docs_command_points_at_the_bundled_user_guide_without_a_url() {
    let mut app = AppState::new();
    let effect = app.dispatch_command("docs");
    assert!(effect.is_none());
    let text = toast_text(&app);
    assert_eq!(text, DOCS_TOAST);
    assert!(text.contains("packages/webdocs/src/content/docs"), "{text}");
    assert!(!text.contains("http"), "{text}");
    let retired_docs_domain = ["ellmgate", "dev"].join(".");
    assert!(!text.contains(&retired_docs_domain), "{text}");
}
