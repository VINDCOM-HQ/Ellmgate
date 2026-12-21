use super::gateway_endpoint;

struct EnvRestore(Vec<(&'static str, Option<String>)>);

impl Drop for EnvRestore {
    fn drop(&mut self) {
        for (name, value) in &self.0 {
            unsafe {
                match value {
                    Some(value) => std::env::set_var(name, value),
                    None => std::env::remove_var(name),
                }
            }
        }
    }
}

fn capture(names: &[&'static str]) -> EnvRestore {
    EnvRestore(
        names
            .iter()
            .map(|name| (*name, std::env::var(name).ok()))
            .collect(),
    )
}

#[test]
fn compaction_reaches_the_gateway_from_managed_config_without_the_env_url() {
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _restore = capture(&["ELLMGATE_GATEWAY_URL", "ELLMGATE_GATEWAY_TOKEN"]);
    let scratch =
        ellmgate_safe_remove::ScratchDir::new("ellmgate-compaction-gateway-endpoint-test")
            .expect("scratch dir");
    let dir = dunce::simplified(scratch.path()).to_path_buf();
    std::fs::write(
        dir.join("ellmgate.json"),
        r#"{"gateway":{"enabled":true,"url":"https://gateway.test/"}}"#,
    )
    .expect("write managed config fixture");
    let _managed = crate::enrollment::console::ManagedDirScope::enter(&dir);
    unsafe {
        std::env::remove_var("ELLMGATE_GATEWAY_URL");
        std::env::set_var("ELLMGATE_GATEWAY_TOKEN", "test-bearer");
    }
    let endpoint = gateway_endpoint();
    drop(scratch);
    let (base_url, token) = endpoint.expect("managed gateway url is used");
    assert_eq!(base_url, "https://gateway.test");
    assert_eq!(token, "test-bearer");
}
