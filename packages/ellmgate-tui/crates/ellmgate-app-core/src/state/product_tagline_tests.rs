use super::*;

#[test]
fn a_community_build_never_calls_itself_enterprise() {
    for idp in [None, Some(IdpType::Local), Some(IdpType::Oidc)] {
        assert_eq!(product_tagline(false, idp), "terminal agent");
    }
}

#[test]
fn an_enterprise_build_on_a_local_sign_in_deployment_drops_the_enterprise_label() {
    assert_eq!(
        product_tagline(true, Some(IdpType::Local)),
        "terminal agent"
    );
}

#[test]
fn an_enterprise_build_says_enterprise_only_once_it_knows_the_deployment_uses_single_sign_on() {
    assert_eq!(product_tagline(true, None), "terminal agent");
    assert_eq!(
        product_tagline(true, Some(IdpType::Oidc)),
        "enterprise terminal agent"
    );
}

#[test]
fn a_new_app_state_starts_with_the_neutral_tagline() {
    assert_eq!(AppState::new().product_tagline(), "terminal agent");
}
