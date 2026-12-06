use std::sync::LazyLock;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use sha2::{Digest, Sha256};

use super::BrokerRefusal;

const STYLE: &str = r#"
:root{color-scheme:light dark;--ground:#EEF3F7;--surface:#ffffff;--text:#07111F;--muted:#2B5C8A;--border:#D5DEE8;--primary:#3FBF8F;--accent:#21B6C7;--ok:#2A9A72;--bad:#ef4444;--lift:0 1px 2px rgba(7,17,31,.06),0 10px 28px rgba(7,17,31,.07)}
@media (prefers-color-scheme: dark){:root{--ground:#07111F;--surface:#172033;--text:#EEF3F7;--muted:#9BB0C7;--border:#243044;--ok:#3FBF8F;--lift:0 1px 2px rgba(0,0,0,.45),0 10px 28px rgba(0,0,0,.35)}}
*{box-sizing:border-box}
body{margin:0;padding:24px;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:var(--ground);color:var(--text);font-family:Inter,"Segoe UI",system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;-webkit-text-size-adjust:100%}
main{width:100%;max-width:34rem}
.card{position:relative;overflow:hidden;padding:32px;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:var(--lift)}
.card::before{content:"";position:absolute;top:0;left:0;right:0;height:3px}
.tone-ok::before{background:linear-gradient(90deg,var(--primary),var(--accent))}
.tone-refused::before{background:var(--bad)}
.brand{margin:0 0 24px;font-family:"Space Grotesk",Inter,system-ui,sans-serif;font-size:12px;font-weight:600;letter-spacing:.18em;text-transform:uppercase;color:var(--muted)}
.status{display:inline-flex;align-items:center;gap:8px;margin:0;padding:4px 12px;border:1px solid var(--border);border-radius:999px;font-size:12px;font-weight:600;letter-spacing:.03em;text-transform:uppercase}
.status svg{width:16px;height:16px;flex:none}
.tone-ok .status{background:color-mix(in srgb,var(--ok) 12%,transparent);border-color:color-mix(in srgb,var(--ok) 34%,transparent)}
.tone-ok .status svg{color:var(--ok)}
.tone-refused .status{background:color-mix(in srgb,var(--bad) 12%,transparent);border-color:color-mix(in srgb,var(--bad) 34%,transparent)}
.tone-refused .status svg{color:var(--bad)}
h1{margin:16px 0 8px;font-family:"Space Grotesk",Inter,system-ui,sans-serif;font-size:25px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
p{margin:0}
.hint{margin-top:16px;font-size:14px;color:var(--muted)}
.proof{margin-top:24px;padding-top:16px;border-top:1px solid var(--border);font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
@media (max-width:480px){body{padding:16px}.card{padding:24px}h1{font-size:22px}}
"#;

const SCRIPT: &str = "try{window.close()}catch(e){}";

const ICON_COMPLETE: &str = r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>"#;

const ICON_REFUSED: &str = r#"<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>"#;

const BRAND: &str = "Ellmgate &middot; MCP authorisation";
const CLOSE_HINT: &str = "You can close this tab.";

static CONTENT_SECURITY_POLICY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src {}; script-src {}",
        source_expression(STYLE),
        source_expression(SCRIPT)
    )
});

fn source_expression(content: &str) -> String {
    format!(
        "'sha256-{}'",
        STANDARD.encode(Sha256::digest(content.as_bytes()))
    )
}

pub(super) fn content_security_policy() -> &'static str {
    CONTENT_SECURITY_POLICY.as_str()
}

pub(super) fn escape_text_node(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

struct Page<'a> {
    title: &'a str,
    tone: &'a str,
    icon: &'a str,
    status: &'a str,
    heading: &'a str,
    lede: String,
    proof: Option<String>,
    attempts_close: bool,
}

pub(super) fn success() -> String {
    render(&Page {
        title: "Authorisation complete",
        tone: "tone-ok",
        icon: ICON_COMPLETE,
        status: "Connected",
        heading: "Authorisation complete",
        lede: "Your account is connected to this service. Go back to the client that sent you here and run the request again.".to_string(),
        proof: None,
        attempts_close: true,
    })
}

pub(super) fn refusal(refusal: &BrokerRefusal) -> String {
    render(&Page {
        title: "Authorisation not completed",
        tone: "tone-refused",
        icon: ICON_REFUSED,
        status: "Not completed",
        heading: "Authorisation not completed",
        lede: escape_text_node(refusal.browser_message()),
        proof: Some(escape_text_node(refusal.code())),
        attempts_close: false,
    })
}

fn render(page: &Page<'_>) -> String {
    let mut document = String::with_capacity(STYLE.len() + 2048);
    document.push_str("<!doctype html>\n<html lang=\"en-AU\">\n<head>\n");
    document.push_str("<meta charset=\"utf-8\">\n");
    document.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n");
    document.push_str("<meta name=\"robots\" content=\"noindex, nofollow\">\n");
    document.push_str(&format!(
        "<title>{} &middot; Ellmgate</title>\n",
        page.title
    ));
    document.push_str("<style>");
    document.push_str(STYLE);
    document.push_str("</style>\n</head>\n<body>\n<main>\n");
    document.push_str(&format!("<section class=\"card {}\">\n", page.tone));
    document.push_str(&format!("<p class=\"brand\">{BRAND}</p>\n"));
    document.push_str(&format!(
        "<p class=\"status\">{}<span>{}</span></p>\n",
        page.icon, page.status
    ));
    document.push_str(&format!("<h1>{}</h1>\n", page.heading));
    document.push_str(&format!("<p class=\"lede\">{}</p>\n", page.lede));
    document.push_str(&format!("<p class=\"hint\">{CLOSE_HINT}</p>\n"));
    if let Some(proof) = page.proof.as_ref() {
        document.push_str(&format!("<p class=\"proof\">Reference {proof}</p>\n"));
    }
    document.push_str("</section>\n</main>\n");
    if page.attempts_close {
        document.push_str("<script>");
        document.push_str(SCRIPT);
        document.push_str("</script>\n");
    }
    document.push_str("</body>\n</html>\n");
    document
}
