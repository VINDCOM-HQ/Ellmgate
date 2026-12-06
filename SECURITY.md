# Security

## Threat Model

### Overview

Ellmgate is an enterprise AI agent platform that runs within your organisation's infrastructure. It provides an agent system with access to tools including shell execution, file operations, and web access, all governed by centrally managed policies and RBAC.

### Trust boundaries

```mermaid
flowchart LR
    subgraph DevHost["🖥️ Developer host (untrusted)"]
        Agent[Ellmgate Agent]
        OSStore["OS Keystore<br/>DPAPI / Keychain / Secret Service"]
        Sandbox[sandbox-netproxy<br/>sandbox-win]
    end

    subgraph Admin["🏢 Admin environment (trusted)"]
        Console[Admin Console]
        GW[Gateway]
        DB[(Postgres<br/>AES-256-GCM at rest)]
        Redis[(Redis<br/>session + pub/sub)]
    end

    subgraph External["🌐 External"]
        IdP[Identity Provider<br/>Community: admin console<br/>Enterprise: external IdP]
        LLM[LLM Providers]
    end

    Agent -- "Ed25519-signed config<br/>(x-ellmgate-config-signature,<br/>key pinned at enrolment)<br/>Bearer JWT" --> GW
    Agent -- "tokens at rest" --> OSStore
    Agent -- "tool calls" --> Sandbox
    GW <--> Console
    Console --> DB
    Console --> Redis
    Agent <--> IdP
    Console <--> IdP
    Agent --> LLM

    classDef untrust fill:#fef2f2,stroke:#dc2626,color:#7f1d1d
    classDef trust fill:#ecfdf5,stroke:#10b981,color:#064e3b
    classDef ext fill:#f1f5f9,stroke:#64748b,color:#1e293b
    class Agent,OSStore,Sandbox untrust
    class Console,GW,DB,Redis trust
    class IdP,LLM ext
```

The developer host is treated as untrusted. Secrets that reach the agent are short-lived bearer tokens only. The agent receives no tenant key material it could use against the server or against other devices: the per-tenant audit signing key is held only inside the admin environment (encrypted at rest), and the per-tenant Ed25519 config signing **private** key is sealed with the tenant data-encryption key and never leaves the admin console. Long-lived provider credentials never leave the admin environment.

Agent credential boundary:

- `GET /api/v1/device/config` and `GET /api/v1/device/bootstrap` strip provider key material (`apiKey`, `encryptedApiKey`, `extraHeaders`) unconditionally (`packages/admin-console/src/lib/server/agent-payload-credentials.ts`). Declarative plugin secrets are never sent to agents: every plugin is delivered with `secrets: {}` and the Gateway resolves secrets server-side.
- No client reads a signing key or secret from the environment, and no console endpoint returns key material.
- Config integrity is not self-certifying. Bootstrap and `/agent/config` responses carry `x-ellmgate-config-signature`, an Ed25519 signature by the tenant's config signing key over an envelope that binds the deployment (`tenantId`), the user, the config version, a short expiry (five minutes, two minutes of clock-skew tolerance), a client request nonce and the SHA-256 of the exact response body. Clients pin the public key at enrolment or on the first trusted bootstrap and never take the verify key from a response body afterwards. Key rotation is announced in advance (the next key is endorsed by the current key) and clients follow the endorsement chain, so rotation needs no client action.
- No tenant-wide key is sent to agents. Clients keep their local secrets and local tamper checks under a per-device random key held in the operating-system keystore (Keychain, Windows Credential Manager or Secret Service), never on disk. Hostnames are sent in plaintext over TLS.
- The admin console's own secrets are sealed with the tenant data-encryption key (AES-256-GCM envelope `ek2:`, bound to tenant, field and record by additional authenticated data). Any other stored form is refused (`packages/admin-console/src/lib/server/tenant-credential-seal.ts`).

### Enterprise Security Controls

Ellmgate extends the base agent with enterprise security features:

- **OIDC authentication**: Every client signs in through OIDC. In Community Edition the admin console is the OIDC issuer and people sign in with local accounts. With an Enterprise licence the console delegates sign-in to an external identity provider — **Entra ID**, **Google**, **Okta**, **Auth0**, **Keycloak**, or any generic OIDC provider. The TUI, Desktop and VS Code use the **authorization code flow with PKCE over a loopback redirect** and fall back to the **device code flow** on SSH or headless hosts.
- **First-run setup**: until the first owner exists, `POST /api/v1/setup` requires a one-time setup code. On first boot the console generates the code (at least 128 bits from a CSPRNG), prints it once to its console log and stores only a hash. The code is compared in constant time, rate limited and audited, it stops working once setup completes, and a restart before setup rotates it. Loopback requests are not exempt. Automated deployments can preset it with `ADMIN_SETUP_TOKEN` (at least 32 characters). Read the code with `docker logs <console container>`.
- **Failed sign-in handling**: every failed local sign-in, rate-limited attempt and lockout is audited (with a hash of the attempted username), sign-in is rate limited per address and per user, and 10 failures lock the account for 30 minutes (PCI DSS 4.0.1 8.3.4). Local passwords need at least 12 characters and are screened against common and breached passwords. **PCI mode** (Settings, Session Timeouts) also caps the console idle timeout at 15 minutes (8.2.8) and requires letters and digits in new passwords (8.3.6).
- **JWKS verification**: RS256 JWT signatures verified against the IdP's JWKS endpoint (5-min cache, SSRF-protected discovery), with claim validation (issuer, audience, expiry, 60-s clock skew).
- **Role-Based Access Control (RBAC)**: Roles map IdP group claims to fine-grained tool / file / URL / env-var permissions. Entra-specific group overage via Microsoft Graph fallback is handled.
- **Policy Engine**: Intent-based rules (delete / write / read / network / env) with path and URL patterns. Admin policies always override user config (appended last so `findLast()` makes them win).
- **Config integrity**: Ed25519 signatures (RFC 8032) by a per-tenant config signing key whose private half never leaves the admin console. Agents verify against a public key pinned at enrolment or first trusted bootstrap, reject forged, expired, replayed or cross-user responses, and fail closed. Locally written managed files are HMAC-SHA256 tamper-checked with a per-device key from the OS keystore.
- **Credential encryption**: server-side secrets use per-tenant envelope encryption under the tenant data key. Provider API keys never reach agents (the Gateway resolves them). Residual agent-side secrets (for example agent OAuth tokens) are encrypted with a per-device random key held in the OS keystore (Windows Credential Manager / Keychain / Secret Service); no tenant-wide key is shared between devices.
- **Audit trail**: Every action logged to Postgres `audit_trail` (HMAC-signed records in a per-tenant hash chain), including the Desktop and VS Code sign-in events, which the engine uploads. A copy in the device OS log is an Enterprise feature.
- **LLM lockdown**: Only admin-provisioned models and API keys are usable; no user-supplied credentials.
- **Sandboxing**: Optional `sandbox-netproxy` (Rust HTTP CONNECT + SOCKS5 allowlist proxy) and `sandbox-win` (Windows AppContainer or restricted-token + Job Object) confine tool execution.

### Agent Permissions

The permission system is enforced by the enterprise policy engine. Administrators configure tool permissions, file access patterns, URL allowlists, env-var rules, and model access through the Admin Console. The agent merges admin policies + role-specific policies + defaults, and the `PermissionNext` ruleset evaluates each tool call at runtime. Every permission decision (allowed / denied / ask-approved / ask-rejected) emits an audit event with the matched rule.

### Server Mode

When the Rust engine's HTTP server runs (`bun run serve:agent` in development binds `127.0.0.1:4096`), it refuses a non-loopback bind; only a debug build allows one, when `ELLMGATE_ALLOW_NONLOOPBACK=1` is set together with `ELLMGATE_SERVER_PASSWORD`. On macOS and Linux the Desktop, VS Code and terminal clients talk to their engine over a Unix socket instead of TCP.

Every TCP `serve` requires a credential. The TUI, Desktop, VS Code and the SDK pass their own password. When no password is configured, the engine generates a 256-bit random password and writes `{url, username, password}` to `serve-credential.json` in the engine state directory with owner-only (`0600`) permissions; it logs only the file path. `bun run serve:agent` and the WebUI and SDK development flow read that file automatically. There is no insecure opt-out, and release builds stay strict.

The engine also rejects, with `403`, any request whose `Origin` header is present and not on the allowed origin list, and any request whose `Sec-Fetch-Site` is `cross-site`, or `same-site` from an origin that is not allowed. Every request with a body must use `Content-Type: application/json`. The `/pty` routes are protected like the rest of the API, and in managed installs creating a terminal needs a signed-in session. The engine sends no CORS headers; browser clients reach it only through a same-origin proxy.

### Model output

Model output is untrusted. Remote images in model-generated Markdown are never loaded automatically: they render as a link placeholder that shows the image's domain. `data:` and `blob:` images still render. The WebUI and the admin console send a Content Security Policy with `img-src 'self' data: blob:`, and model-generated artifacts render under their own restrictive policy. The Desktop app opens only paths inside the workspace, after a confirmation.

### Out of Scope

| Area                                   | Why it is outside this policy                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| **What LLM providers do with prompts** | Each provider you connect applies its own retention and privacy terms               |
| **Third-party MCP servers**            | Servers an administrator registers run under their operators' security, not ours    |
| **Hosting environment**                | Hardening the operating system, network and containers stays with your organisation |

---

# Supported versions

Ellmgate is released from the `main` branch. Security fixes go into the latest release only.

| Version                     | Supported                         |
| --------------------------- | --------------------------------- |
| Latest release on `main`    | Yes                               |
| Earlier releases            | No; upgrade to the latest release |
| Unreleased branches & forks | No                                |

# Reporting Security Issues

Reports from researchers and customers help keep every Ellmgate deployment safer. Tell us privately first, and we will credit you in the fix notes unless you would rather stay anonymous.

To report a security issue, please email **support@vindcom.com.au** with "Security" in the subject line and include:

- A description of the vulnerability
- Steps to reproduce
- Potential impact assessment

We will acknowledge receipt within 3 business days and provide a timeline for remediation.

## Responsible Disclosure

Please do not publicly disclose the vulnerability until we have had a reasonable opportunity to address it. We commit to keeping you informed of progress toward a fix.
