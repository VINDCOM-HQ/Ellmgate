use std::sync::Arc;
use std::time::{Duration, SystemTime};

use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

const FIXTURE: &str =
    include_str!("../../../../platform-core/test/fixtures/network-proxy/trusted-ca.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PemCase {
    name: String,
    input: String,
    canonical: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListCase {
    name: String,
    input: Value,
    canonical: Option<Vec<String>>,
    error: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fixture {
    pems: Vec<PemCase>,
    lists: Vec<ListCase>,
}

fn fixture() -> Fixture {
    serde_json::from_str(FIXTURE).expect("trusted CA fixture parses")
}

struct Authority {
    pem: String,
    issuer: Issuer<'static, KeyPair>,
}

fn authority(name: &str, not_before: SystemTime, not_after: SystemTime) -> Authority {
    let key = KeyPair::generate().expect("authority key");
    let mut params = CertificateParams::new(Vec::<String>::new()).expect("authority params");
    params.distinguished_name.push(DnType::CommonName, name);
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.not_before = not_before.into();
    params.not_after = not_after.into();
    let certificate = params.self_signed(&key).expect("authority certificate");
    Authority {
        pem: certificate.pem(),
        issuer: Issuer::new(params, key),
    }
}

fn current_authority(name: &str) -> Authority {
    let now = SystemTime::now();
    authority(
        name,
        now - Duration::from_secs(3600),
        now + Duration::from_secs(86_400),
    )
}

fn leaf(issuer: &Authority, names: &[&str]) -> (String, String) {
    let now = SystemTime::now();
    leaf_for_period(
        issuer,
        names,
        now - Duration::from_secs(1800),
        now + Duration::from_secs(1800),
    )
}

fn leaf_for_period(
    issuer: &Authority,
    names: &[&str],
    not_before: SystemTime,
    not_after: SystemTime,
) -> (String, String) {
    let key = KeyPair::generate().expect("leaf key");
    let mut params = CertificateParams::new(
        names
            .iter()
            .map(|name| name.to_string())
            .collect::<Vec<_>>(),
    )
    .expect("leaf params");
    params.is_ca = IsCa::ExplicitNoCa;
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.not_before = not_before.into();
    params.not_after = not_after.into();
    let certificate = params
        .signed_by(&key, &issuer.issuer)
        .expect("leaf certificate");
    (certificate.pem(), key.serialize_pem())
}

#[test]
fn pem_text_canonicalises_or_rejects_exactly_like_platform_core() {
    for case in fixture().pems {
        let result = canonical_pem(&case.input).map_err(PemError::code);
        match (&case.canonical, &case.error) {
            (Some(canonical), None) => {
                assert_eq!(result.as_deref(), Ok(canonical.as_str()), "{}", case.name);
                assert_eq!(canonical_pem(canonical).as_deref(), Ok(canonical.as_str()));
            }
            (None, Some(error)) => assert_eq!(result, Err(error.as_str()), "{}", case.name),
            _ => panic!("fixture {} must have exactly one outcome", case.name),
        }
    }
}

#[test]
fn pem_lists_parse_or_reject_exactly_like_platform_core() {
    for case in fixture().lists {
        let result = canonical_pem_list(&case.input);
        match (&case.canonical, case.error) {
            (Some(canonical), None) => assert_eq!(result.as_ref(), Ok(canonical), "{}", case.name),
            (None, Some(true)) => assert!(result.is_err(), "{}", case.name),
            _ => panic!("fixture {} must have exactly one outcome", case.name),
        }
    }
}

#[test]
fn only_a_current_certificate_authority_is_trusted() {
    let now = SystemTime::now();
    let current = current_authority("Bank Inspection Root");
    assert!(inspect(&current.pem, now).is_ok());
    let (leaf_pem, _) = leaf(&current, &["proxy.corp.example"]);
    assert_eq!(inspect(&leaf_pem, now).err(), Some(CaProblem::NotCa));
    let expired = authority(
        "Old Root",
        now - Duration::from_secs(10 * 86_400),
        now - Duration::from_secs(86_400),
    );
    assert_eq!(inspect(&expired.pem, now).err(), Some(CaProblem::Expired));
    let future = authority(
        "Future Root",
        now + Duration::from_secs(86_400),
        now + Duration::from_secs(10 * 86_400),
    );
    assert_eq!(
        inspect(&future.pem, now).err(),
        Some(CaProblem::NotYetValid)
    );
    assert_eq!(
        inspect(
            "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
            now
        )
        .err(),
        Some(CaProblem::Invalid)
    );
}

#[test]
fn unusable_authorities_are_dropped_and_usable_ones_kept() {
    let now = SystemTime::now();
    let good = current_authority("Good Root");
    let (leaf_pem, _) = leaf(&good, &["example.com"]);
    let kept = usable_authorities(&[good.pem.clone(), leaf_pem, String::from("junk")], now);
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].pem, canonical_pem(&good.pem).expect("canonical"));
}

#[test]
fn authorities_come_from_the_managed_config_and_the_machine_policy_together() {
    let first = current_authority("First");
    let second = current_authority("Second");
    let config = json!({ "trustedCaCertificates": [first.pem.clone()] });
    let merged = configured_pems(&config, &[second.pem.clone(), first.pem.clone()]);
    assert_eq!(
        merged,
        vec![
            canonical_pem(&first.pem).expect("first"),
            canonical_pem(&second.pem).expect("second")
        ]
    );
    assert!(configured_pems(&json!({}), &[]).is_empty());
    assert!(configured_pems(&json!({ "trustedCaCertificates": "junk" }), &[]).is_empty());
}

#[test]
fn tool_files_hold_the_custom_authorities_and_a_full_bundle() {
    let scratch = crate::test_workspace_guard::isolated_dir("network-trust-files");
    let ca = current_authority("Tool Root");
    let authorities = usable_authorities(std::slice::from_ref(&ca.pem), SystemTime::now());
    let files = write_tool_files(&scratch, &authorities).expect("files written");
    let extra = std::fs::read_to_string(&files.extra).expect("extra file");
    let bundle = std::fs::read_to_string(&files.bundle).expect("bundle file");
    assert_eq!(extra, authorities[0].pem);
    assert!(bundle.ends_with(&authorities[0].pem));
    assert!(bundle.matches("-----BEGIN CERTIFICATE-----").count() > 50);
    let env: std::collections::BTreeMap<String, String> =
        tool_env_for(Some(&files)).into_iter().collect();
    let bundle_path = files.bundle.to_string_lossy().to_string();
    for name in [
        "SSL_CERT_FILE",
        "REQUESTS_CA_BUNDLE",
        "GIT_SSL_CAINFO",
        "CURL_CA_BUNDLE",
    ] {
        assert_eq!(env.get(name), Some(&bundle_path), "{name}");
    }
    assert_eq!(
        env.get("NODE_EXTRA_CA_CERTS"),
        Some(&files.extra.to_string_lossy().to_string())
    );
    assert!(tool_env_for(None).is_empty());
    assert!(write_tool_files(&scratch, &[]).is_none());
    assert!(!files.extra.exists() && !files.bundle.exists());
    let _ = std::fs::remove_dir_all(&scratch);
}

async fn tls_server(certificate: &str, key: &str) -> std::net::SocketAddr {
    use rustls::pki_types::pem::PemObject;
    let chain = vec![
        rustls::pki_types::CertificateDer::from_pem_slice(certificate.as_bytes())
            .expect("server certificate"),
    ];
    let key = rustls::pki_types::PrivateKeyDer::from_pem_slice(key.as_bytes()).expect("server key");
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("protocols")
    .with_no_client_auth()
    .with_single_cert(chain, key)
    .expect("server config");
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(stream).await else {
                    return;
                };
                let mut buffer = [0u8; 4096];
                let _ = tls.read(&mut buffer).await;
                let _ = tls
                    .write_all(
                        b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
                    )
                    .await;
                let _ = tls.shutdown().await;
            });
        }
    });
    address
}

fn client_trusting(authorities: Vec<TrustedCa>) -> reqwest::Client {
    let set = Arc::new(TrustSet::new(1, authorities));
    let source: TrustSource = Arc::new(move || set.clone());
    reqwest::Client::builder()
        .use_preconfigured_tls(tls_config_with(source).expect("tls config"))
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("client builds")
}

#[tokio::test]
async fn a_server_signed_by_a_managed_authority_is_trusted() {
    let ca = current_authority("Inspection Root");
    let (certificate, key) = leaf(&ca, &["localhost"]);
    let address = tls_server(&certificate, &key).await;
    let client = client_trusting(usable_authorities(
        std::slice::from_ref(&ca.pem),
        SystemTime::now(),
    ));
    let response = client
        .get(format!("https://localhost:{}/", address.port()))
        .send()
        .await
        .expect("a managed authority is trusted");
    assert_eq!(response.status(), 200);
}

#[tokio::test]
async fn a_server_signed_by_an_unknown_authority_is_refused() {
    let ca = current_authority("Inspection Root");
    let other = current_authority("Someone Else");
    let (certificate, key) = leaf(&ca, &["localhost"]);
    let address = tls_server(&certificate, &key).await;
    let url = format!("https://localhost:{}/", address.port());
    assert!(client_trusting(Vec::new()).get(&url).send().await.is_err());
    let wrong = client_trusting(usable_authorities(
        std::slice::from_ref(&other.pem),
        SystemTime::now(),
    ));
    assert!(wrong.get(&url).send().await.is_err());
}

#[tokio::test]
async fn a_server_with_the_wrong_name_is_refused_even_with_a_trusted_authority() {
    let ca = current_authority("Inspection Root");
    let (certificate, key) = leaf(&ca, &["elsewhere.example"]);
    let address = tls_server(&certificate, &key).await;
    let client = client_trusting(usable_authorities(
        std::slice::from_ref(&ca.pem),
        SystemTime::now(),
    ));
    assert!(
        client
            .get(format!("https://localhost:{}/", address.port()))
            .send()
            .await
            .is_err()
    );
}

#[test]
fn trust_is_never_read_from_the_process_environment() {
    for file in [
        "network_trust.rs",
        "network_trust/verifier.rs",
        "network_trust/verifier/apple.rs",
    ] {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(file);
        let source = std::fs::read_to_string(&path).expect("engine source");
        assert!(!source.contains("env::var"), "{file}");
        assert!(!source.contains("danger_accept_invalid"), "{file}");
    }
}

#[tokio::test]
async fn an_expired_server_leaf_is_refused_even_with_a_trusted_authority() {
    let ca = current_authority("Expired Leaf Test Root");
    let now = SystemTime::now();
    let (certificate, key) = leaf_for_period(
        &ca,
        &["localhost"],
        now - Duration::from_secs(1800),
        now - Duration::from_secs(300),
    );
    let address = tls_server(&certificate, &key).await;
    let client = client_trusting(usable_authorities(&[ca.pem], now));
    assert!(
        client
            .get(format!("https://localhost:{}/", address.port()))
            .send()
            .await
            .is_err()
    );
}

#[test]
fn tool_files_are_replaced_atomically_and_leave_no_temporary_files() {
    let scratch = crate::test_workspace_guard::isolated_dir("network-trust-atomic");
    let ca = current_authority("Atomic Root");
    let authorities = usable_authorities(std::slice::from_ref(&ca.pem), SystemTime::now());
    std::fs::create_dir_all(&scratch).expect("dir");
    std::fs::write(scratch.join("extra-ca.pem"), "stale").expect("stale file");
    let files = write_tool_files(&scratch, &authorities).expect("files written");
    assert_eq!(
        std::fs::read_to_string(&files.extra).expect("extra"),
        authorities[0].pem
    );
    let leftovers: Vec<String> = std::fs::read_dir(&scratch)
        .expect("listing")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
    let _ = std::fs::remove_dir_all(&scratch);
}

#[cfg(unix)]
#[test]
fn tool_files_are_owner_only_and_never_follow_a_planted_link() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = crate::test_workspace_guard::isolated_dir("network-trust-link");
    let outside = crate::test_workspace_guard::isolated_dir("network-trust-outside").join("victim");
    std::fs::write(&outside, "untouched").expect("victim");
    std::fs::create_dir_all(&scratch).expect("dir");
    std::os::unix::fs::symlink(&outside, scratch.join("ca-bundle.pem")).expect("planted link");
    let ca = current_authority("Link Root");
    let authorities = usable_authorities(std::slice::from_ref(&ca.pem), SystemTime::now());
    let files = write_tool_files(&scratch, &authorities).expect("files written");
    assert_eq!(
        std::fs::read_to_string(&outside).expect("victim"),
        "untouched"
    );
    for path in [&files.extra, &files.bundle] {
        let metadata = std::fs::symlink_metadata(path).expect("metadata");
        assert!(metadata.file_type().is_file());
        assert_eq!(metadata.permissions().mode() & 0o777, 0o600);
    }
    let _ = std::fs::remove_dir_all(&scratch);
}
