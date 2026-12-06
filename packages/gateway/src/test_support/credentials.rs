pub fn credential_url(scheme: &str, user: &str, password: &str, location: &str) -> String {
    [scheme, "://", user, ":", password, "@", location].concat()
}
