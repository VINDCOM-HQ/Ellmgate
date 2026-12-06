use super::*;

pub fn product_tagline(enterprise_sign_in_available: bool, idp: Option<IdpType>) -> &'static str {
    if enterprise_sign_in_available && idp == Some(IdpType::Oidc) {
        "enterprise terminal agent"
    } else {
        "terminal agent"
    }
}

impl AppState {
    pub fn product_tagline(&self) -> &'static str {
        product_tagline(
            self.enterprise_auth.available(),
            self.auth_config.as_ref().map(|config| config.idp_type),
        )
    }
}

#[cfg(test)]
#[path = "product_tagline_tests.rs"]
mod tests;
