use std::time::{Duration, Instant};

use super::{contains_credential, detect, redact, rules, MAX_CHUNK_BYTES, RULE_SPECS};
use crate::redaction::Severity;

fn kinds(text: &str) -> Vec<String> {
    detect(text)
        .into_iter()
        .map(|finding| finding.kind)
        .collect()
}

const PEM_BODY: &str = "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun";

fn credential_url(scheme: &str, user: &str, password: &str, location: &str) -> String {
    [scheme, "://", user, ":", password, "@", location].concat()
}

fn redacted_url(scheme: &str, marker: &str, location: &str) -> String {
    [scheme, "://", "[REDACTED", ":", marker, "]", "@", location].concat()
}

fn connection_string(fields: &[(&str, &str)]) -> String {
    fields
        .iter()
        .map(|(name, value)| [*name, "=", *value].concat())
        .collect::<Vec<_>>()
        .join(";")
}

fn jdbc_url(subprotocol: &str, rest: &str) -> String {
    ["jdbc", subprotocol, rest].join(":")
}

fn pem_begin(label: &str) -> String {
    format!("-----BEGIN {label}-----")
}

fn pem_end(label: &str) -> String {
    format!("-----END {label}-----")
}

#[test]
fn every_rule_compiles() {
    assert_eq!(rules().len(), RULE_SPECS.len());
}

#[test]
fn provider_prefixed_keys_are_redacted_by_kind() {
    let cases = [
        (
            "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123",
            "anthropic_key",
        ),
        ("sk-proj-abcdefghijklmnopqrstuvwxyz0123456789", "openai_key"),
        ("sk-abcdefghijklmnopqrstuvwxyz012345", "openai_key"),
        ("ghp_0123456789abcdefghijklmnopqrstuvwxyz", "github_token"),
        (
            "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ",
            "github_pat",
        ),
        ("glpat-abcdefghij0123456789", "gitlab_pat"),
        ("xoxb-1234567890-abcdefghijkl", "slack_token"),
        ("AKIAZ3QJ7XKP4M2NVB6R", "aws_access_key"),
        ("AIzaSyA0123456789abcdefghijklmnopqrstuv", "google_api_key"),
        ("sk_live_0123456789abcdEFGH", "stripe_key"),
        (
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl",
            "jwt",
        ),
    ];
    for (secret, kind) in cases {
        let text = format!("value {secret} end");
        assert_eq!(
            redact(&text),
            format!("value [REDACTED:{kind}] end"),
            "{secret}"
        );
        assert_eq!(kinds(&text), vec![kind.to_string()], "{secret}");
        assert!(contains_credential(&text), "{secret}");
    }
}

#[test]
fn pem_private_key_blocks_are_redacted_whole() {
    let pem = format!(
        "{}\n{PEM_BODY}\n{}",
        pem_begin("RSA PRIVATE KEY"),
        pem_end("RSA PRIVATE KEY")
    );
    assert_eq!(redact(&format!("a {pem} b")), "a [REDACTED:private_key] b");
    let truncated = format!("{}\n{PEM_BODY}", pem_begin("PRIVATE KEY"));
    assert_eq!(redact(&truncated), "[REDACTED:private_key]");
    let findings = detect(&pem);
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].severity, Severity::Critical);
}

#[test]
fn bearer_values_are_redacted_but_the_scheme_is_kept() {
    assert_eq!(
        redact("Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD"),
        "Authorization: Bearer [REDACTED:bearer_token]"
    );
}

#[test]
fn url_userinfo_and_connection_strings_are_redacted() {
    assert_eq!(
        redact(&credential_url(
            "postgres",
            "admin",
            "sup3rSecretPass",
            "db:5432/app"
        )),
        redacted_url("postgres", "connection_string_credentials", "db:5432/app")
    );
    assert_eq!(
        redact(&format!(
            "see {}",
            credential_url("https", "user", "pa55word", "idp.example/cb")
        )),
        format!(
            "see {}",
            redacted_url("https", "url_credentials", "idp.example/cb")
        )
    );
}

#[test]
fn password_and_secret_assignments_are_redacted() {
    assert_eq!(
        redact("password=\"pw1\""),
        "password=\"[REDACTED:assigned_password]\""
    );
    assert_eq!(
        redact("login password=hunter2 ok"),
        "login password=[REDACTED:assigned_password] ok"
    );
    assert_eq!(
        redact("db.password: s3cr3t-value"),
        "db.password: [REDACTED:assigned_password]"
    );
    assert_eq!(
        redact("{\"client_secret\":\"q8Zr2LmN0pX4vB7c\"}"),
        "{\"client_secret\":\"[REDACTED:assigned_secret]\"}"
    );
    assert_eq!(
        redact("API_KEY=q8Zr2LmN0pX4vB7c"),
        "API_KEY=[REDACTED:assigned_secret]"
    );
    assert_eq!(
        redact("/login?token=q8Zr2LmN0pX4vB7c&next=/"),
        "/login?token=[REDACTED:assigned_secret]&next=/"
    );
}

#[test]
fn benign_text_and_placeholders_are_kept() {
    let placeholder_pem = format!(
        "{}\nREDACTED\n{}",
        pem_begin("RSA PRIVATE KEY"),
        pem_end("RSA PRIVATE KEY")
    );
    let kept = [
        "The quarterly report shows revenue increased by twelve percent.",
        "max_tokens=4096 temperature=0.2",
        "token_count=12 input_token: 42",
        "password: String",
        "password=${DB_PASSWORD}",
        "token: {{ secrets.TOKEN }}",
        "api_key=process.env.OPENAI_API_KEY",
        "password=changeme",
        "secret = \"your_secret_here\"",
        "password=\"[REDACTED:assigned_password]\"",
        "sk-proj-xxxxxxxxxxxxxxxxxxxxxxxx",
        "example value: AKIAIOSFODNN7EXAMPLE",
        "Bearer [REDACTED:bearer_token]",
        "postgres://admin@db:5432/app",
        "https://example.com/path?page=2",
        "token == other_token",
        placeholder_pem.as_str(),
        "let token = None;",
        "",
    ];
    for text in kept {
        assert_eq!(redact(text), text, "{text}");
        assert!(!contains_credential(text), "{text}");
        assert!(detect(text).is_empty(), "{text}");
    }
}

#[test]
fn redaction_is_idempotent() {
    let text = "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 password=hunter2 Bearer abcdefghijklmnopqrstuvwxyz0123456789";
    let once = redact(text);
    assert_eq!(redact(&once), once);
    assert!(!contains_credential(&once));
}

#[test]
fn overlapping_matches_are_redacted_once() {
    assert_eq!(
        redact("api_key=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789"),
        "api_key=[REDACTED:openai_key]"
    );
}

#[test]
fn findings_report_one_based_lines() {
    let text = "line one\nline two\nAKIAZ3QJ7XKP4M2NVB6R";
    let findings = detect(text);
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].line, 3);
    assert_eq!(findings[0].redacted, "[REDACTED:aws_access_key]");
    assert_eq!(findings[0].pattern, "AWS Access Key ID");
    assert!(!format!("{findings:?}").contains("AKIAZ3QJ7XKP4M2NVB6R"));
}

#[test]
fn input_larger_than_one_chunk_is_redacted_everywhere() {
    let filler = "benign log line without secrets\n".repeat(MAX_CHUNK_BYTES / 16);
    let text = format!("AKIAZ3QJ7XKP4M2NVB6R\n{filler}ghp_0123456789abcdefghijklmnopqrstuvwxyz\n");
    let redacted = redact(&text);
    assert!(!redacted.contains("AKIAZ3QJ7XKP4M2NVB6R"));
    assert!(!redacted.contains("ghp_0123456789abcdefghijklmnopqrstuvwxyz"));
    assert_eq!(redacted.len(), text.len() - 20 - 40 + 25 + 23);
    let findings = detect(&text);
    assert_eq!(findings.len(), 2);
    assert_eq!(findings[1].line, filler.lines().count() + 2);
}

#[test]
fn multibyte_text_across_chunk_boundaries_is_preserved() {
    let text = "é".repeat(MAX_CHUNK_BYTES);
    assert_eq!(redact(&text), text);
}

const ABSOLUTE_SCAN_BUDGET: Duration = Duration::from_secs(20);
const SAMPLE_FRACTION: usize = 8;
const MAX_SCALING_FACTOR: u32 = 32;
const SAMPLE_RUNS: usize = 3;

fn scan_time(text: &str) -> Duration {
    let started = Instant::now();
    let _ = redact(text);
    let _ = contains_credential(text);
    let _ = detect(text);
    started.elapsed()
}

fn sample_prefix(text: &str) -> &str {
    let cut = (0..=text.len() / SAMPLE_FRACTION)
        .rev()
        .find(|index| text.is_char_boundary(*index))
        .unwrap_or(0);
    &text[..cut]
}

fn fastest_sample_time(sample: &str) -> Duration {
    (0..SAMPLE_RUNS)
        .map(|_| scan_time(sample))
        .min()
        .unwrap_or(Duration::ZERO)
}

fn assert_fast(text: &str) {
    let sample = sample_prefix(text);
    let sample_time = fastest_sample_time(sample);
    let full_time = scan_time(text);
    let scaling_bound = sample_time.saturating_mul(MAX_SCALING_FACTOR);
    assert!(
        full_time < ABSOLUTE_SCAN_BUDGET || full_time <= scaling_bound,
        "took {full_time:?} on {} bytes against {sample_time:?} on {} bytes, beyond both the {ABSOLUTE_SCAN_BUDGET:?} budget and {MAX_SCALING_FACTOR}x linear scaling",
        text.len(),
        sample.len()
    );
}

#[test]
fn hostile_inputs_finish_in_bounded_time() {
    let size = 2 * 1024 * 1024;
    assert_fast(&"password=".repeat(size / 9));
    assert_fast(&format!("sk-{}", "a".repeat(size)));
    assert_fast(&"postgres://a:".repeat(size / 13));
    assert_fast(&pem_begin("PRIVATE KEY").repeat(size / 27));
    assert_fast(&"Bearer ".repeat(size / 7));
    assert_fast(&"eyJaaaaaaaaa.".repeat(size / 13));
    assert_fast(&"a".repeat(size));
    assert_fast(&"secret=\"".repeat(size / 8));
}

#[test]
fn authorization_and_cookie_headers_are_redacted() {
    let cases = [
        (
            "Authorization: Basic dXNlcjpwYXNzd29yZA==",
            "Authorization: Basic [REDACTED:auth_header]",
        ),
        (
            "Proxy-Authorization: Negotiate YIIabc123def",
            "Proxy-Authorization: Negotiate [REDACTED:auth_header]",
        ),
        (
            "{\"authorization\": \"Token abcd1234efgh\"}",
            "{\"authorization\": \"Token [REDACTED:auth_header]\"}",
        ),
        (
            "authorization=abcd1234efgh",
            "authorization=[REDACTED:auth_header]",
        ),
        (
            "Cookie: sid=abc123; theme=dark",
            "Cookie: [REDACTED:cookie_header]",
        ),
        (
            "Set-Cookie: session=xyz789; Path=/; HttpOnly",
            "Set-Cookie: [REDACTED:cookie_header]",
        ),
        (
            "{\"cookie\": \"sid=abc123\"}",
            "{\"cookie\": \"[REDACTED:cookie_header]\"}",
        ),
    ];
    for (text, expected) in cases {
        assert_eq!(redact(text), expected, "{text}");
    }
}

#[test]
fn connection_string_password_segments_are_redacted() {
    let jdbc_expected = jdbc_url(
        "sqlserver",
        "//h;user=sa;password=[REDACTED:connection_string_password]",
    );
    let cases = [
        (
            format!(
                "{};",
                connection_string(&[
                    ("Server", "db"),
                    ("Database", "app"),
                    ("User Id", "sa"),
                    ("Password", "S3cr3t Pass"),
                ])
            ),
            "Server=db;Database=app;User Id=sa;Password=[REDACTED:connection_string_password];",
        ),
        (
            connection_string(&[("Pwd", "abc123"), ("Server", "x")]),
            "Pwd=[REDACTED:connection_string_password];Server=x",
        ),
        (
            jdbc_url(
                "sqlserver",
                &format!(
                    "//h;{}",
                    connection_string(&[("user", "sa"), ("password", "pa55w0rd")])
                ),
            ),
            jdbc_expected.as_str(),
        ),
        (
            format!(
                "{};",
                connection_string(&[("Driver", "{ODBC}"), ("Server", "h"), ("PWD", "hunter2")])
            ),
            "Driver={ODBC};Server=h;PWD=[REDACTED:connection_string_password];",
        ),
    ];
    for (text, expected) in cases {
        assert_eq!(redact(&text), expected, "{text}");
    }
}

#[test]
fn secret_cli_flags_are_redacted() {
    let cases = [
        (
            "cli --password hunter2 --verbose",
            "cli --password [REDACTED:cli_secret_flag] --verbose",
        ),
        ("--passwd=hunter2", "--passwd=[REDACTED:cli_secret_flag]"),
        (
            "run --token q8Zr2LmN0pX4",
            "run --token [REDACTED:cli_secret_flag]",
        ),
        ("x --secret=abc123", "x --secret=[REDACTED:cli_secret_flag]"),
        (
            "x --api-key=q8Zr2LmN0pX4",
            "x --api-key=[REDACTED:cli_secret_flag]",
        ),
        (
            "x --client-secret 'abc def ghi'",
            "x --client-secret '[REDACTED:cli_secret_flag]'",
        ),
    ];
    for (text, expected) in cases {
        assert_eq!(redact(text), expected, "{text}");
    }
}

#[test]
fn pass_keys_and_arrow_assignments_are_redacted() {
    let cases = [
        ("DB_PASS=hunter22", "DB_PASS=[REDACTED:assigned_password]"),
        ("pass: hunter22", "pass: [REDACTED:assigned_password]"),
        (
            "smtp.pass = hunter22",
            "smtp.pass = [REDACTED:assigned_password]",
        ),
        (
            "passphrase=correct-horse",
            "passphrase=[REDACTED:assigned_password]",
        ),
        ("db_pwd=hunter22", "db_pwd=[REDACTED:assigned_password]"),
        (
            "'password' => 'hunter2'",
            "'password' => '[REDACTED:assigned_password]'",
        ),
        (
            ":api_key => \"q8Zr2LmN0pX4vB7c\"",
            ":api_key => \"[REDACTED:assigned_secret]\"",
        ),
    ];
    for (text, expected) in cases {
        assert_eq!(redact(text), expected, "{text}");
    }
}

#[test]
fn new_families_keep_benign_text() {
    let kept = [
        "compass=north",
        "passport: AB123",
        "bypass=true",
        "pass=ok",
        "docker login --password-stdin",
        "cli --token-file /tmp/token",
        "cli --password $PW",
        "cli --password --verbose",
        "Authorization: Bearer",
        "authorization: string",
        "Authorization: Bearer [REDACTED:bearer_token]",
        "Cookie: [REDACTED:cookie_header]",
        "read the cookie policy",
        "Server=db;Database=app;Trusted_Connection=True;",
        "Password=;Server=x",
        "Server=db;Password=${DB_PASSWORD};",
        "x => y",
    ];
    for text in kept {
        assert_eq!(redact(text), text, "{text}");
        assert!(!contains_credential(text), "{text}");
    }
}

#[test]
fn new_families_are_idempotent_and_bounded() {
    let text = [
        "Authorization: Basic dXNlcjpwYXNzd29yZA==",
        "Cookie: sid=abc123",
        &format!(
            "{};",
            connection_string(&[("Server", "h"), ("Password", "pw12")])
        ),
        "cli --token q8Zr2LmN0pX4",
        "DB_PASS => 'hunter22'",
    ]
    .join("\n");
    let once = redact(&text);
    assert_eq!(redact(&once), once);
    assert!(!contains_credential(&once));
    let size = 2 * 1024 * 1024;
    assert_fast(&"authorization: ".repeat(size / 15));
    assert_fast(&"Cookie: ".repeat(size / 8));
    assert_fast(&";password=".repeat(size / 10));
    assert_fast(&" --token ".repeat(size / 9));
    assert_fast(&"_pass=>".repeat(size / 7));
}

#[test]
fn enrollment_tokens_and_integration_keys_are_redacted() {
    assert_eq!(
        redact("join with egt_ab12CD.q8Zr2LmN0pX4vB7c-_xy now"),
        "join with [REDACTED:enrollment_token] now"
    );
    assert_eq!(
        redact("key igk_0123456789abcdef0123456789abcdef done"),
        "key [REDACTED:integration_key] done"
    );
    let kept = [
        "egt_short.tooShort",
        "egt_abcdef",
        "igk_0123456789abcdef",
        "igk_ZZZZ0123456789abcdef0123456789abcdef",
        "legt_ab12CD.q8Zr2LmN0pX4vB7c",
    ];
    for text in kept {
        assert_eq!(redact(text), text, "{text}");
    }
}

fn straddling(secret: &str, filler_unit: &str) -> String {
    let lead = MAX_CHUNK_BYTES - secret.len() / 2;
    let filler = filler_unit.repeat(lead / filler_unit.len() + 1);
    format!("{}{secret} tail", &filler[..lead])
}

#[test]
fn a_token_across_the_chunk_boundary_is_redacted_whole() {
    let token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    let text = straddling(token, "x ");
    let redacted = redact(&text);
    assert!(!redacted.contains("ghp_0123"), "token head leaked");
    assert!(!redacted.contains("uvwxyz"), "token tail leaked");
    assert_eq!(redacted.matches("[REDACTED:github_token]").count(), 1);
    assert_eq!(detect(&text).len(), 1);
}

#[test]
fn a_pem_block_across_the_chunk_boundary_is_redacted_whole() {
    let body = format!("{PEM_BODY}\n").repeat(8);
    let pem = format!(
        "{}\n{body}{}",
        pem_begin("PRIVATE KEY"),
        pem_end("PRIVATE KEY")
    );
    let text = straddling(&pem, "benign line\n");
    let redacted = redact(&text);
    assert!(!redacted.contains(PEM_BODY), "pem body leaked");
    assert!(!redacted.contains(&pem_end("PRIVATE KEY")));
    assert_eq!(redacted.matches("[REDACTED:private_key]").count(), 1);
    assert!(redacted.ends_with("[REDACTED:private_key] tail"));
}

#[test]
fn chunking_never_slices_inside_a_multibyte_character() {
    for shift in 0..4 {
        let text = format!(
            "{}{}",
            "a".repeat(shift),
            "日本".repeat(MAX_CHUNK_BYTES / 2)
        );
        assert_eq!(redact(&text), text);
    }
}

#[test]
fn well_known_test_card_numbers_are_redacted() {
    for pan in [
        "4111111111111111",
        "5555555555554444",
        "378282246310005",
        "4111 1111 1111 1111",
        "5555-5555-5555-4444",
    ] {
        let text = format!("card {pan} declined");
        assert_eq!(
            redact(&text),
            "card [REDACTED:payment_card_number] declined",
            "{pan}"
        );
        assert_eq!(
            kinds(&text),
            vec!["payment_card_number".to_string()],
            "{pan}"
        );
    }
}

#[test]
fn numbers_that_fail_luhn_or_lack_an_issuer_prefix_are_kept() {
    for text in [
        "card 4111111111111112 declined",
        "epoch 1731456000000 ms",
        "id 9000000000000008 ok",
        "mixed 4111 1111-1111 1111 separators",
        "ref ab4111111111111111cd",
        "long 941111111111111111111",
    ] {
        assert_eq!(redact(text), text, "{text}");
        assert!(!contains_credential(text), "{text}");
    }
}

#[test]
fn track_two_data_is_redacted_whole() {
    let text = "swipe ;4111111111111111=29121011000012345678? ok";
    assert_eq!(redact(text), "swipe [REDACTED:card_track2] ok");
    assert_eq!(kinds(text), vec!["card_track2".to_string()]);
}

#[test]
fn track_one_data_is_redacted_whole() {
    let text = "t1 %B4111111111111111^DOE/JANE^2912101100001234567? ok";
    assert_eq!(redact(text), "t1 [REDACTED:card_track1] ok");
}

#[test]
fn track_data_with_a_non_luhn_number_is_kept() {
    let text = "swipe ;4111111111111112=29121011000012345678? ok";
    assert_eq!(redact(text), text);
}
