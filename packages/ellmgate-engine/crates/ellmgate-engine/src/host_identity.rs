const FALLBACK_HOSTNAME: &str = "unknown-host";
const MAX_HOSTNAME_LEN: usize = 255;
const MAX_UPN_LEN: usize = 255;

fn clean(value: &str, max: usize) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty() && trimmed.len() <= max && !trimmed.chars().any(char::is_control))
        .then(|| trimmed.to_string())
}

fn env_value(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .and_then(|value| clean(&value, MAX_UPN_LEN))
}

pub(crate) fn hostname_from(os_value: Option<String>, env_fallback: Option<String>) -> String {
    os_value
        .and_then(|value| clean(&value, MAX_HOSTNAME_LEN))
        .or_else(|| env_fallback.and_then(|value| clean(&value, MAX_HOSTNAME_LEN)))
        .unwrap_or_else(|| String::from(FALLBACK_HOSTNAME))
}

pub fn resolve_hostname() -> String {
    let os_value = gethostname::gethostname().into_string().ok();
    let env_fallback = env_value("COMPUTERNAME").or_else(|| env_value("HOSTNAME"));
    hostname_from(os_value, env_fallback)
}

pub(crate) fn machine_upn_from(
    username: Option<String>,
    dns_domain: Option<String>,
) -> Option<String> {
    let username = username?;
    let upn = match dns_domain {
        Some(domain) => format!("{username}@{domain}"),
        None => username,
    };
    clean(&upn.to_lowercase(), MAX_UPN_LEN)
}

pub(crate) fn resolve_machine_upn() -> Option<String> {
    machine_upn_from(
        env_value("USERNAME").or_else(|| env_value("USER")),
        env_value("USERDNSDOMAIN"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostname_prefers_the_os_value_then_the_environment_then_a_fallback() {
        assert_eq!(
            hostname_from(
                Some(String::from(" build-01 ")),
                Some(String::from("env-host"))
            ),
            "build-01"
        );
        assert_eq!(
            hostname_from(Some(String::new()), Some(String::from("env-host"))),
            "env-host"
        );
        assert_eq!(hostname_from(None, None), FALLBACK_HOSTNAME);
        assert_eq!(
            hostname_from(Some(String::from("bad\nhost")), None),
            FALLBACK_HOSTNAME
        );
        assert_eq!(
            hostname_from(Some("h".repeat(256)), None),
            FALLBACK_HOSTNAME
        );
    }

    #[test]
    fn resolved_hostname_is_never_empty() {
        assert!(!resolve_hostname().is_empty());
    }

    #[test]
    fn machine_upn_joins_the_domain_when_present() {
        assert_eq!(
            machine_upn_from(
                Some(String::from("John")),
                Some(String::from("CONTOSO.COM"))
            ),
            Some(String::from("john@contoso.com"))
        );
        assert_eq!(
            machine_upn_from(Some(String::from("Alice")), None),
            Some(String::from("alice"))
        );
        assert_eq!(
            machine_upn_from(None, Some(String::from("contoso.com"))),
            None
        );
    }
}
