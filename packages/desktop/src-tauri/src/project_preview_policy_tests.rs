use super::*;

#[test]
fn accepts_websites_and_explicit_local_dev_origins() {
    for input in [
        "https://example.com/",
        "http://www.example.com/help",
        "https://docs.example.org:8443/path",
        "http://localhost:5173/",
        "http://127.0.0.1:3000/",
        "https://[::1]:4443/page?sort=desc#preview",
    ] {
        assert!(project_preview_url(input).is_some(), "{input}");
    }
}

#[test]
fn rejects_non_web_addresses_credentials_and_private_literals() {
    for input in [
        "http://router/",
        "http://server.internal/",
        "http://127.0.0.1.evil.local:3000/",
        "http://127.0.0.1@evil.example:3000/",
        "http://user:secret@127.0.0.1:3000/",
        "http://127.1:3000/",
        "http://127.0.0.2:3000/",
        "http://10.0.0.2:3000/",
        "http://0x7f000001:3000/",
        "http://%31%32%37%2e0.0.1:3000/",
        "http://[::ffff:127.0.0.1]:3000/",
        "http://127.0.0.1:0/",
        "http://127.0.0.1:80/",
        "http://[::1]/",
        "http://127.0.0.1:65536/",
        "http://127.0.0.1:3000\\outside",
        "https://example.com/\r\n",
        "file:///tmp/project/index.html",
        "tauri://localhost/",
    ] {
        assert!(project_preview_url(input).is_none(), "{input}");
    }
}

#[test]
fn public_links_and_redirects_stay_outside_private_and_app_origins() {
    let initial = project_preview_url("https://example.com/").unwrap();
    let local_app = project_preview_url("http://127.0.0.1:4096/").unwrap();
    let server = project_preview_url("https://gateway.example.com/").unwrap();
    let policy = NavigationPolicy::new(initial, vec![local_app, server]);
    for input in ["https://www.example.org/", "https://elsewhere.example.com/"] {
        assert!(policy.allows(&Url::parse(input).unwrap()), "{input}");
    }
    for input in [
        "https://gateway.example.com/settings",
        "https://rebind.example.com:4096/",
        "http://localhost:3000/",
        "http://192.168.1.2/",
        "http://host.local/",
        "file:///tmp/project/",
        "data:text/html,<p>Test</p>",
    ] {
        assert!(!policy.allows(&Url::parse(input).unwrap()), "{input}");
    }
}

#[test]
fn local_preview_navigation_stays_at_its_approved_origin() {
    let initial = project_preview_url("http://127.0.0.1:3000/").unwrap();
    let policy = NavigationPolicy::new(initial, vec![]);
    assert!(policy.allows(&Url::parse("http://127.0.0.1:3000/next").unwrap()));
    for input in [
        "https://127.0.0.1:3000/",
        "http://127.0.0.1:4000/",
        "https://example.com/",
    ] {
        assert!(!policy.allows(&Url::parse(input).unwrap()), "{input}");
    }
}
