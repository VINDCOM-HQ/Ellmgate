# @vindcom/enterprise-core

The Community surface of enterprise-core for Ellmgate: OIDC helpers (discovery, token validation, claim extraction, provider factory, sign-in freshness, device authorization, ID token claims), the OIDC error codes and the audit event schema. Everything in this package ships in the Community Edition; Enterprise Edition capabilities are loaded through fail-closed seams and are not part of this package.

Shared Zod schemas, API contracts, the config transform and the crypto, HMAC and rate-limiting primitives are **not** here: they live in [`@vindcom/platform-core`](../platform-core/README.md), which every edition ships.

**Stack:** TypeScript + Zod | **Runtime:** Bun (the OIDC modules are browser-safe)

## Architecture

```mermaid
flowchart TB
  subgraph Core["packages/enterprise-core/src/"]
    direction TB
    Audit["audit/<br/><sub>AuditEvent union, event IDs,<br/>event-log bridge, bus event mapper</sub>"]
    Auth["auth/<br/><sub>oidc-error-codes</sub>"]
    Oidc["oidc/<br/><sub>Discovery, JWKS validation, claim extraction,<br/>provider-factory, sign-in freshness, device authorization</sub>"]
  end

  subgraph Consumers["Consumers"]
    Admin["admin-console"]
    App["app (OIDC discovery)"]
  end

  Admin --> Core
  App --> Core

  classDef admin fill:#4f46e5,color:#fff,stroke:#312e81
  classDef surfaces fill:#0ea5e9,color:#fff,stroke:#075985
  class Core,Audit,Auth,Oidc admin
  class Admin,App surfaces
```

## OIDC (`oidc/`, `auth/`)

| Module                      | Purpose                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oidc/token-validation`     | RS256 JWKS signature verification, 5-min cache, SSRF protection, force-refresh on `kid` miss                                                                            |
| `oidc/discovery`            | OpenID Connect discovery document fetching + caching                                                                                                                    |
| `oidc/claim-extractors`     | Provider-specific claim presets (Entra, Okta, Auth0, Keycloak, Google)                                                                                                  |
| `oidc/provider-factory`     | Discovery URL builders for Entra, Google, Okta, Auth0, Keycloak, and generic OIDC; resolves from `SSO_*` (admin console) or `ELLMGATE_SSO_*` (Desktop and TUI) env vars |
| `oidc/sign-in-freshness`    | `auth_time` / `max_age` freshness checks                                                                                                                                |
| `oidc/device-authorization` | OAuth device authorization grant helpers (polling interval limits, response schemas)                                                                                    |
| `oidc/id-token-claims`      | ID token claim validation (issuer, audience, expiry with clock skew)                                                                                                    |
| `auth/oidc-error-codes`     | Shared OIDC login and discovery error names and codes                                                                                                                   |

Supported IdP types: `entra`, `oidc`, `okta`, `auth0`, `keycloak`, `google`

## Audit (`audit/`)

`AuditEvent` is a Zod **discriminated union** keyed on `category` (`auth` | `tool_call` | `config` | `session` | `model_access` | `advisor` | `security`). The same union drives the event ID mapping (1000 to 9103, with 9999 for an unknown action):

| Category       | Range     | Events                                     |
| -------------- | --------- | ------------------------------------------ |
| `auth`         | 1000-1099 | login, token refresh, logout, UPN mismatch |
| `tool_call`    | 2000-2099 | allow, deny, ask decisions                 |
| `config`       | 3000-3099 | load, update, error, policy applied        |
| `session`      | 4000-4099 | created, completed, error                  |
| `model_access` | 5000-5099 | usage, denials                             |
| `usage`        | 7000-7099 | usage reports and limits                   |
| `credential`   | 8000-8099 | key derivation, encryption, redaction      |
| `security`     | 9000-9099 | secrets, injection, PCI, PII, canary       |
| `advisor`      | 9100-9199 | advisor decisions                          |

`bus-event-mapper` and `pattern-fingerprint` map and fingerprint events; `AgentAuditBatch.firstMismatchedEventId` finds an uploaded event whose id is not its catalogue id.

## Testing

```bash
cd packages/enterprise-core && bun test
```

Tests are co-located (`*.test.ts`) or under `test/`, and cover OIDC token validation, discovery, claim extractors, provider factory, sign-in freshness and audit events.
