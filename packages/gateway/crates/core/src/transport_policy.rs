use std::str::FromStr;

use sqlx::postgres::{PgConnectOptions, PgSslMode};

pub fn development_from(mode: Option<&str>, node_env: Option<&str>, debug_build: bool) -> bool {
    debug_build && mode == Some("development") && node_env != Some("production")
}

pub fn development() -> bool {
    development_from(
        std::env::var("ELLMGATE_ENV").ok().as_deref(),
        std::env::var("NODE_ENV").ok().as_deref(),
        cfg!(debug_assertions),
    )
}

pub fn postgres_options(url: &str, development: bool) -> Result<PgConnectOptions, sqlx::Error> {
    let options = PgConnectOptions::from_str(url)?;
    if !development && !matches!(options.get_ssl_mode(), PgSslMode::VerifyFull) {
        return Err(sqlx::Error::Configuration(
            "Gateway PostgreSQL requires sslmode=verify-full outside explicit development".into(),
        ));
    }
    if !development && options.get_socket().is_some() {
        return Err(sqlx::Error::Configuration(
            "Gateway PostgreSQL requires a verified TLS network connection".into(),
        ));
    }
    Ok(options)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plaintext_requires_explicit_development_and_a_debug_build() {
        for mode in [
            None,
            Some(""),
            Some("production"),
            Some("test"),
            Some("Development"),
        ] {
            assert!(!development_from(mode, None, true));
        }
        assert!(development_from(Some("development"), None, true));
        assert!(!development_from(
            Some("development"),
            Some("production"),
            true
        ));
        assert!(!development_from(Some("development"), None, false));
    }

    #[test]
    fn postgres_requires_verified_tls_outside_development() {
        for mode in ["disable", "allow", "prefer", "require", "verify-ca"] {
            let url = format!("postgresql://fixture@localhost/db?sslmode={mode}");
            assert!(postgres_options(&url, false).is_err());
            assert!(postgres_options(&url, true).is_ok());
        }
        assert!(postgres_options("postgresql://fixture@localhost/db", false).is_err());
        assert!(
            postgres_options(
                "postgresql://fixture@localhost/db?sslmode=verify-full",
                false
            )
            .is_ok()
        );
    }
}
