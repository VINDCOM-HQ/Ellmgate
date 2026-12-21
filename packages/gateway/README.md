<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../assets/brand/ellmgate-full-logo-light.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../assets/brand/ellmgate-full-logo.svg" />
    <img src="../../assets/brand/ellmgate-full-logo.svg" alt="Ellmgate" width="360" />
  </picture>
</p>

<p align="center">
  <sub>by</sub><br/>
  <img src="../../assets/brand/vindcom-transparent.svg" alt="VINDCOM" width="120" />
</p>

# ellmgate-gateway

LLM inference gateway for a single-tenant, self-hosted Ellmgate deployment (one
deployment serves one configured enterprise tenant). Rust + **Axum** + **tokio**
reverse-proxy / service gateway that sits between the agent (or WebUI) and the
admin console, plus LLM providers. Enforces authentication, model allowlists, rate limits, and
audit. Provider API keys never leave the server.

Backed by **PostgreSQL** (`sqlx`) for the deployment's tenant state and **Redis** for rate
limiting / ephemeral caches. Image attachments have EXIF / XMP / IPTC metadata
stripped before forwarding.

Dependency choices in `Cargo.toml`:

- `img-parts` strips the EXIF, XMP, IPTC and text chunks from JPEG and PNG
  attachments without re-encoding, so the pixel bytes and image quality are
  unchanged.
- AWS Bedrock (SigV4 signing and the event stream) uses the typed AWS SDK
  (`aws-config`, `aws-sdk-bedrockruntime`, `aws-credential-types`). It is
  heavier than a hand-written client, but it is well tested and its fixes
  arrive with the AWS releases.
- The `p256` dev-dependency lets the DPoP unit tests generate P-256 key pairs
  and sign proof JWTs.

The attachment policy comes from the console's attachment policy
(`GET /internal/v1/gateway/attachment-policy`, set on the Policies page as an
`attachment` policy), read whenever a request carries attachments or image URLs.
`process_attachments` (`src/routes/chat/attachments.rs`) applies every field on
OpenAI chat completions, the Responses API and native session turns: `enabled`
(403 `attachments_disabled`), `maxFileBytes`, `maxTotalBytes` and `maxFileCount`
(413 `attachment_limit_exceeded`) and `allowedMimeTypes` (422
`attachment_type_not_allowed`), with the same code in the header and body on
the native and OpenAI-compatible wires. Each limit is capped at the gateway ceiling of
10 MB per file, 30 MB in total and 10 files. Remote image URLs
(`src/openai_media.rs`) are refused before any fetch when attachments are off,
when uploaded files and URLs together exceed `maxFileCount`, or when
`allowedMimeTypes` lists no image type, and each fetch is capped at
`maxFileBytes`.

Attachments stay on the user message they were attached to, on every provider
(`ChatMessage.attachments` in `crates/core/src/providers.rs`, never serialised),
so earlier files reach the model again on later turns. `src/routes/chat/turn_files.rs`
splits a turn's files into the current ones (the latest user message of this
request, refused as above) and the carried ones (earlier messages: from the
request on client-held and integration histories, from `chat_message_attachments`
on server-held sessions). Carried files fill what the limits leave, newest
first; once one does not fit, it and every older one are left out, and a file
that can no longer be sent (type, size, bytes, scanner, model inputs) is left
out on its own. The model gets a system note and the reply the
`x-ellmgate-attachments-omitted` header when anything was left out
([attachments carried across turns](https://docs.ellmgate.ai)).

Before a turn reaches the provider, the gateway checks the current turn's image and PDF
attachments against the selected model's input modalities (an earlier file the model
does not take is left out instead). The console reads
them from the models.dev catalogue (`inputModalities` on
`GET /internal/v1/gateway/users/{userId}/models`) and the gateway reads them
through `AdminClient::model_input_support`. When the catalogue says the model
does not take that input, the turn is refused with
`422 model_image_input_unsupported` or `422 model_pdf_input_unsupported`
(`src/routes/chat/model_inputs.rs`). The refusal happens before the user message
or the attachment is stored. A model the catalogue does not list, or lists
without modalities, is not refused. A provider that still refuses a request with
400, 413, 415 or 422 answers `400 provider_request_rejected` with fixed text
(`PROVIDER_REQUEST_REJECTED` in `crates/core/src/service_refusal.rs`), and the
`provider_rejected` turn code once the stream is open. The provider's own error
text never reaches the client. The gateway log keeps the provider's error code,
type and parameter, with the chat `request_id` and the HTTP `correlation_id`
(the `x-request-id` the client sees).

## Why it exists

A browser cannot enforce enterprise controls: API keys placed in JS are
exfiltrable, rate limits are client-side suggestions, and audit logs are
user-controlled. The gateway is the only trust boundary between the browser and
the LLM where these controls can be enforced.

```mermaid
flowchart LR
    Browser[Browser / WebUI<br/>or Agent]
    GW[Gateway<br/><sub>Axum + tokio</sub>]
    Admin[Admin Console<br/><sub>RBAC, keys, audit</sub>]
    OAI[OpenAI]
    Anth[Anthropic]
    Azure[Azure OpenAI]
    Google[Google]

    Browser -->|Bearer JWT or igk_ key| GW
    GW -->|GATEWAY_TO_CONSOLE_TOKEN, licensed signal + EGT, fail closed| Admin
    GW --> OAI
    GW --> Anth
    GW --> Azure
    GW --> Google

    classDef surface fill:#0ea5e9,stroke:#0369a1,color:#fff
    classDef agent fill:#10b981,stroke:#047857,color:#fff
    classDef admin fill:#4f46e5,stroke:#3730a3,color:#fff
    classDef ext fill:#64748b,stroke:#334155,color:#fff
    class Browser surface
    class GW agent
    class Admin admin
    class OAI,Anth,Azure,Google ext
```

## Editions

The gateway builds as two binaries from one tree.

| Binary                         | Built from                                                                                | Image                                                                        | Contents                                                                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ellmgate-gateway` (Community) | `packages/gateway` (`src/main.rs` calls `server::run(extensions::community())`)           | `packages/gateway/Dockerfile`                                                | No-op content scanner, advisor and attachment scanner; no wiki client or Enterprise migrations; no evaluation worker; delegated bot tokens refused          |
| `ellmgate-gateway-enterprise`  | The Enterprise Edition gateway crate, which calls `server::run` with its own `Extensions` | The Enterprise gateway image, installed as `/usr/local/bin/ellmgate-gateway` | Content DLP suite, in-process Advisor, HTTP attachment scanner, wiki client and Enterprise migrations, evaluation worker, delegated bot token admission       |

- **Seam.** `src/extensions.rs` defines `Extensions`: `edition`, `content_scanner`, `advisor`, `attachment_scanner`, `enterprise_migrator`, `auth` (delegated bot token admission), `eval_worker`, `wiki` (`Option<&'static dyn WikiExtension>`, see below), plus `is_enterprise()`. `server::run` installs them once per process (`extensions::install`); `extensions::current()` returns the installed set or `extensions::community()`. `build_content_scanner`, `build_advisor` and `attachment_hygiene::build_scanner` call the installed factories. `content_scanner` is an `Option`: Community installs none, so `build_content_scanner` returns `None`. Web egress applies the layered credential refusal (`refuse_secret_query`, `refuse_secret_url` in `src/web/governance.rs`) after any scan, in both editions. A scan returns an optional `ReplyMasker` (`gateway_core::content_dlp`, with `StreamMasker` for streamed replies) that `stream_and_persist` and compaction apply through `mask_reply` and `reply_stream`; Enterprise term masking implements it in `masking.rs` in `gateway-enterprise`. `JwtVerifier` captures `current().auth` when it is built.
- **Runtime checks, not features.** There is no `enterprise` Cargo feature. EGT observability (`observability_from_license` in `routes/chat/turn_gates.rs`) requires `current().is_enterprise()` and the licence grant. Every Enterprise capability still needs an activated Enterprise licence.
- **Wiki seam.** `src/wiki_seam.rs` holds only the data types the chat stream carries (`WikiInjectMeta`, `WikiContextFetch`, `EvidenceFileRef`, `SessionEvidencePublish`), the consent request body, the `WikiExtension` trait (`licensed`, `fetch_context`, `publish_session_evidence`, `list_sections`, `read_section`, `set_memory_consent`, `get_memory_consent`) and `strip_enterprise_wiki_context_messages`, the Community control that drops caller-forged `<enterprise-wiki-context>` system blocks before any provider call (`src/wiki_seam_tests.rs`). The Courier client, subject-context envelope, workload mTLS transport, evidence enqueue, wiki browse and memory consent live in the Enterprise gateway crate, which also makes the licence decision (`licensed`, from the cached licence and its entitlement). `prepare.rs` keeps the extension on `StartStreamParams.wiki` only when `routes::wiki::licensed_wiki` admits the cached licence, so a Community or unlicensed turn never fetches wiki context or publishes evidence.
- **Console licence refusals.** A request log post (`POST /internal/v1/gateway/request-logs`) counts as a licence refusal only when the console answers `403` with the code `license_required` (`is_licence_refusal_body` in `src/console_refusal.rs`, checked by `record_request_log` in `src/admin.rs`); any other `403` is an ordinary failed write. An evaluation claim refused with any `403` pauses the evaluation worker. On a refusal the gateway pauses that delivery: 60 s first, doubling to 30 min (for request logs, to 5 min once the console has accepted at least one), reset by the next accepted call (`RefusalBackoff` in `src/console_refusal.rs`; `send_request_log` in `src/routes/chat/request_log.rs`). Request logs made while paused are held, not dropped, but only while the gateway's latest licence read shows an Enterprise licence that allows the request log (usable, Enterprise tier, and an entitlement that grants `gatewayRequestLog`) (`RequestLogDelivery` in `src/routes/chat/request_log_delivery.rs`): up to 1,000 records wait in memory, oldest dropped first and counted as `overflowed` beyond that, and they are delivered when the pause ends (a flush is scheduled for the retry time), after the next accepted record, or as soon as the gateway sees the licence change, whichever comes first. A licence change resets the pause: every fresh licence read (`license_status_http` in `src/admin/admin_client_1.rs`) is fingerprinted by status, licensed, tier and whether the entitlement grants `gatewayRequestLog`, and a different fingerprint lifts the pause (`RefusalBackoff::reset`) and flushes the held records, so requests made right after an Enterprise licence returns are recorded without waiting for the pause or a restart. The record the console refused for the licence is not held, because the console decided it is not recordable. A record made while the deployment is on the Community licence, or before the gateway has read any licence, is discarded and counted as `discarded`, even if the Enterprise licence returns before it would be flushed (owner decision), so nothing from a Community period is ever recorded. Records held while the console already refuses (it moved to Community before the gateway read the change) are discarded the moment the gateway's licence read stops allowing the request log, and each held record carries the Enterprise period it was made in (`HeldRecord.enterprise_period`, advanced by `end_enterprise_period` on every change from allowed to not allowed), so a flush delivers only records of the current period while the licence allows them: a record made just before a downgrade the gateway saw, whatever the order of the two, is discarded even after the Enterprise licence returns. A change between Enterprise states that still allow the request log (active to grace period, say) keeps the held records. The held count is logged at each backoff step after the first warning and as `held_while_paused` when the console accepts request logs again. Tests: `src/console_refusal_tests.rs`, `src/routes/chat/request_log_refusal_tests.rs`, `src/admin_request_log_client_tests.rs` and the worker tests.
- **Wiki reads and memory consent.** `GET /api/v1/wiki/sections`, `GET /api/v1/wiki/sections/{key}` and `GET /api/v1/wiki/retrieval` (`src/routes/wiki.rs`) answer `403` with `code` and `x-ellmgate-error-code` `license_required` (`ForbiddenReason::EnterpriseEditionRequired`, `crates/core/src/error.rs`) when no wiki extension is installed or `licensed_wiki` refuses the cached licence; an over-long or blank section key is a `400` first. `GET /api/v1/wiki/retrieval?query=&limit=&persona=` takes a trimmed query of 1 to 2,000 characters with no control characters other than newline and tab, a `limit` of 1 to 20 (default 8) and an optional `persona` name (the MCP routes' rule: trimmed, 1 to 128 bytes, no control characters), refuses any other parameter with `400`, and answers the bounded document `{"data": {"text", "sections": [{"sectionKey", "heading", "classification", "maturity"}]}}`, which does not page; `classification` and `maturity` are closed values. After the licence check the route applies the persona rule of the turn path: it resolves the named persona, or the caller app's default persona (`PersonaApp::for_caller` from the declared client), and refuses with `403 wiki_search_not_permitted` when that persona denies the installed extension's search tool (`WikiExtension::search_tool`) or cannot be resolved (`require_search_permitted`; the same `wiki_seam::persona_permits_search` decides `WikiParticipation::for_turn`, so a persona that keeps wiki context out of a turn also refuses the search). The Community seam names no Enterprise tool: the extension supplies the tool name, and without an extension a turn never participates. The Enterprise crate refuses a delegated bot session whose grant lacks the wiki search tool with `403 wiki_tool_not_delegated` before any other call, maps the caller to its directory subject and clearance, and sends the Courier retrieval with a server-derived subject envelope, so ABAC and clearance are applied by the wiki service. A retrieval the wiki service serves in shadow or disabled mode, or that injects nothing, answers empty text and no sections. `PUT`/`GET /api/v1/sessions/{id}/memory-consent` (`src/routes/session_memory_consent.rs`) answer `403` with `code` `license_required` when no extension is installed (`installed_wiki`); the Enterprise crate checks the destination, licence, directory subject and session ownership in that order.
- **Evaluations (Enterprise).** The evaluation worker is part of the Enterprise Edition and starts only through `Extensions.eval_worker`. Each run also needs the `evaluations` feature in the entitlement token (`EvaluationsEntitlement::Licensed`); without it the run fails with `evaluations_not_licensed` before any model call.
- **Container image.** Both gateway images run on `cgr.dev/chainguard/glibc-dynamic`, pinned by digest (the free tier publishes only `latest`), as uid and gid 1001 with `/app/logs` owned by that user. The runtime has no shell, package manager or `curl`, so the image `HEALTHCHECK` and the Compose health check run `ellmgate-gateway health` (`src/health_probe.rs`): it sends `GET /health` to the address in `GATEWAY_BIND_ADDR` (loopback when bound to every address) and exits 0 only on a 2xx answer.
- **Community build.** The Community manifests never name an Enterprise crate, so `cargo build --locked`, `cargo clippy` and `cargo test --locked` work on the Community tree alone.
- **Tests.** `src/extensions_tests.rs` (Community no-ops, no evaluation worker), `src/routes/wiki_tests.rs` and `tests/web_routes_proof.rs` (the `403` refusal), `src/routes/session_memory_consent_tests.rs` (the consent refusal) and `src/wiki_seam_tests.rs` (the forged-context strip). Test doubles shared with the Enterprise crate (`test_support::fake_admin`, `scripted_provider`, `web::test_admin`) compile under the `testing` feature.

## Routes

| Path             | Notes                                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `/health`        | Liveness / readiness probes                                                                                                              |
| `/chat`          | Streaming chat completion (default rate limit 3000 / min)                                                                                |
| `/sessions`      | Session CRUD                                                                                                                             |
| `/messages`      | Message read / delete                                                                                                                    |
| `/models`        | Model catalogue (tenant-scoped allowlist)                                                                                                |
| `/personas`      | Persona catalogue                                                                                                                        |
| `/skills`        | Skill catalogue                                                                                                                          |
| `/mcp`           | Per-user MCP inventory, tool call, connections                                                                                           |
| `/web`           | AI web search, page fetch and client egress events under the web access policy; `/internal/v1/console/web-search/health` (service token) |
| `/client-events` | WebUI client diagnostic events, logged under `ellmgate_gateway::client_events` (see Client diagnostic events)                            |
| `/commands`      | Slash command catalogue                                                                                                                  |
| `/shared`        | WebUI chat sharing to a named audience, authorised by the admin console on every view (see Session sharing)                              |

## Authentication & crypto

- **OIDC Bearer JWT** for interactive clients (WebUI, TUI, desktop). Verified against the trusted issuer set published by the admin console (see [Token trust](#token-trust)); every such bearer request also carries a device proof in `x-ellmgate-device-proof` (see [Device proof for bearer tokens](#device-proof-for-bearer-tokens)). Sender-constrained tokens use `Authorization: DPoP` (RFC 9449).
- **Integration Access Keys** (`igk_…` static Bearer tokens) for server automation (n8n, LangChain, custom services). Validated via Admin Console internal endpoint; cached in Redis (`ibgw:ik:{hash}`, 60s TTL). Integration keys send no device proof and no DPoP proof.
- **GATEWAY_TO_CONSOLE_TOKEN** and **CONSOLE_TO_GATEWAY_TOKEN**: one Bearer secret per direction between the gateway and the admin console, never for external callers. The gateway sends `GATEWAY_TO_CONSOLE_TOKEN` on `/internal/v1/gateway/*` and checks `CONSOLE_TO_GATEWAY_TOKEN` on `/internal/v1/console/*` (`require_service_token`, `src/routes/admin.rs`) and, together with a console assertion, on the console assistant's `POST /v1/chat/completions` (see [Console assistant assertion](#console-assistant-assertion)). Both are required, at least 32 characters, and must differ (`service_tokens_from`, `src/config.rs`). Neither route family carries a tenant: the gateway serves the deployment tenant it learns at startup (`AdminRuntime::deployment_tenant`, `src/admin.rs`) and refuses an admin console call scoped to any other (`require_deployment_tenant`, `src/admin/http_support.rs`).
- **AES-256-GCM** credential cache per tenant/user with HKDF-derived keys.
- Rate limiting per user / tenant / integration key via Redis (`ibgw:rl:ik:{key_id}:{minute}` for keys).
- **Browser CORS:** `GATEWAY_CORS_ALLOWED_ORIGINS` is validated at startup (`parse_cors_allowed_origins`, `src/config_cors.rs`, tests in `src/config_cors_tests.rs`), mirroring the console's `parseConfiguredOrigin` (`packages/admin-console/src/lib/server/configured-origins.ts`). Each comma-separated entry must be an exact origin, `scheme://host[:port]`, and is normalised to the browser's serialisation (lowercase host, default port and trailing `/` dropped, duplicates removed). `*`, `null`, a path, query, fragment or credentials, and any scheme other than `http`/`https` are startup errors that name the entry. Release builds also refuse `http://` origins unless the host is `localhost` or a loopback address; debug builds accept them. When the list is non-empty, Gateway allowlists those origins and methods `GET, POST, PUT, PATCH, DELETE`. `PUT` is required so WebUI can call `PUT /api/v1/sessions/{id}/memory-consent` (the session memory consent choice). Origins stay an explicit allowlist; missing `PUT` fails the browser preflight even though the route itself accepts PUT.

### Token trust

Which issuers the gateway accepts is managed by the admin console, not by gateway environment variables. The mode is chosen at boot by `trust_mode_from` (`src/config.rs`):

- **Managed (default).** Used when neither `GATEWAY_OIDC_ISSUER` nor `GATEWAY_OIDC_DISCOVERY_URL` is set. `TrustSync` (`src/trusted_issuers/sync.rs`) polls `GET {GATEWAY_ADMIN_CONSOLE_URL}/internal/v1/gateway/trusted-issuers` with `Authorization: Bearer <GATEWAY_TO_CONSOLE_TOKEN>` (`src/trusted_issuers/source.rs`; no redirects, 15 s timeout). The poll interval is `GATEWAY_TRUST_SYNC_INTERVAL_SECS` (default 30, clamped to 10–300, ±20% jitter). At startup a failed fetch is retried with back-off from 1 s up to `min(interval, 30 s)`. In this mode `GATEWAY_OIDC_AUDIENCE`, `GATEWAY_OIDC_ADDITIONAL_AUDIENCES`, `GATEWAY_OIDC_CLAIM_USER_ID`, `GATEWAY_OIDC_CLAIM_TENANT_ID` and `GATEWAY_OIDC_TENANT_DIRECTORY_ID` are ignored, and a startup warning lists any that are set (`build_token_trust` in `src/server.rs`). The resolved default issuer is the console itself, with discovery at `{GATEWAY_ADMIN_CONSOLE_URL}/.well-known/openid-configuration` and keys at `/api/oidc/jwks`, the routes the console serves (`resolve_oidc_config` in `src/config.rs`; `src/trusted_issuers/community_default_tests.rs`).
- **Static (override).** Used when `GATEWAY_OIDC_ISSUER` or `GATEWAY_OIDC_DISCOVERY_URL` is set. The gateway trusts exactly that one issuer, configured by the `GATEWAY_OIDC_*` variables, as it did before managed trust existed. It logs a startup warning that SSO changes made in the admin console will not reach it.

**The document.** The console builds it in `packages/admin-console/src/lib/server/gateway-trusted-issuers.ts` and serves it with `Cache-Control: no-store`. It holds a `revision` (SHA-256 of the canonical JSON of the issuer list and the session policy), a `session_policy` (`{"absolute_timeout_hours": 0..720}`, see [Absolute session timeout](#absolute-session-timeout-asvs-50-v732)) and one or two issuers:

| Entry        | When present                                      | Contents                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `local`      | Always                                            | Issuer exactly equal to the console's `ADMIN_CONSOLE_URL`, audience `ellmgate-gateway`, the console's public RS256 JWKS inlined (private key members are never published), tenant claim `tid`. When SSO is enabled, `allowed_client_ids` restricts console-issued tokens to the console chat and assistant clients (`ellmgate-console`, `ellmgate-console-chat`); otherwise it is `null`. `require_auth_time` is always `true` |
| `enterprise` | SSO enabled and complete in **Identity Provider** | Provider, discovery URL (`ProviderFactory.discoveryUrlFor`, `packages/enterprise-core/src/oidc/provider-factory.ts`), audiences (agent client ids and additional audiences, minus the admin console client id), tenant directory id, user id claim, and required claims (`hd` for Google Workspace). `require_auth_time` is `true` only when the stored agent session assurance is `idp_auth_time`                             |

**Console assertion keys.** Beside the issuers the document carries `consoleAssertionKeys`, `{"keys": [<public JWK>, ...]}`: the public keys of the console assertion key, the console's dedicated key for the console assistant's `console-assertion+jwt` (see [Console assistant assertion](#console-assistant-assertion)). Each key is `{"kty": "RSA", "n", "e", "alg": "RS256", "use": "sig", "kid"}` with `kid` matching `^ca1-[A-Za-z0-9_-]{43}$` (`ca1-` and the key's RFC 7638 thumbprint), one to four keys, sorted by `kid`, and never a key of the `local` issuer: no `kid` appears in both, and the assertion keys are never in the `local` entry's `jwks` (`TrustedIssuersDocument.ConsoleAssertionKeys` in `packages/platform-core/src/internal-api/trusted-issuers.ts`; built by `buildTrustedIssuers`). The member is covered by the `revision` (the canonical JSON hashed is `{issuers, sessionPolicy, devicePolicy?, consoleAssertionKeys?}`) and by the signature. The console omits it only while it has no assertion key, which it creates on the first trust document it serves, so a gateway that has synced once has it. Keys rotate every 30 days: the next key is published together with the active one for at least 15 minutes before the console signs with it, and a retired key stays published for 15 minutes after (`ConsoleAssertionKeys`, `packages/admin-console/src/lib/server/console-assertion-keys.ts`). The gateway reads the member into the installed trust set (`TrustedIssuersDocument::console_assertion_key_set`, `TrustedIssuerSet::with_console_assertion_keys`) and refuses the whole document when a key is outside that contract (another member, type, algorithm or use, private key material, a kid without the `ca1-` form, a repeated kid, a kid of a `local` issuer key, more than four keys or none), or when a `local` issuer key carries a `ca1-` kid (`validate_console_assertion_keys` in `src/trusted_issuers/model.rs`; tests in `src/trusted_issuers/console_assertion_keys_wire_tests.rs`).

The console omits the enterprise entry, with a server warning, when the discovery URL is missing or unsafe, there are no audiences, there is no tenant directory id, Google has no Workspace domain, or the user id claim is mutable.

**Signature.** The console signs the exact response bytes with its Ed25519 config-signing key (`signGatewayTrustDocument`, `packages/admin-console/src/lib/server/gateway-trust-signature.ts`) and sends the envelope in `x-ellmgate-config-signature`. It is the same ConfigSignature v2 envelope agents verify (`packages/platform-core/src/security/config-signature.ts`), with `typ: "gateway_trust"`, `userId: "gateway"`, `tenantId` = the deployment tenant (`resolveConfiguredIntegrationTenantId`), `version` = the document `revision`, a 300 s lifetime, and the rotation `next` and `chain` links. Because `typ` differs, an agent config response can never be accepted as a trust document and a trust document can never be accepted as agent config.

The gateway verifies before it parses (`HttpTrustedIssuerSource::verified_document`, `src/trusted_issuers/source.rs`; `verify`, `src/trusted_issuers/signature.rs`, a pinned-only port of the engine verifier):

- The trust anchor comes only from `GATEWAY_CONFIG_TRUST_ANCHOR`. The verify key is never taken from a response (no trust on first use).
- Refused: a missing or malformed header, `typ` other than `gateway_trust` or `userId` other than `gateway`, a `tenantId` different from the one in a full trust anchor pin, a signer that is neither pinned nor endorsed through `chain` by a pinned key, a bad signature, a body whose SHA-256 differs from `bodySha256`, a lifetime over 1 h, and `iat` / `exp` outside 120 s of clock skew.
- The envelope `version` must equal the document `revision`.
- Replay: a document whose `iat` is older than the newest one already accepted is refused. The high-water mark is held in memory and starts again on restart, where the 300 s lifetime bounds replay.
- After each accepted document the working anchor rolls forward to the signer plus the announced `next` key, while the pinned key stays trusted (`TrustAnchor::merged_with`).

Any verification failure is a sync failure: the gateway keeps its last-known-good set.

**Pin (`GATEWAY_CONFIG_TRUST_ANCHOR`).** Copy it from the admin console, **Settings → Config signing → Copy pin value** (`kid:publicKey`). `parse_anchor` (`src/trusted_issuers/signature.rs`) also accepts `{"kid":"…","publicKey":"…"}` or a full trust anchor `{"v":1,"tenantId":"…","keys":[…]}` (up to 4 keys; a `tenantId` there is enforced). Startup rules (`trust_verification_from`, `src/config.rs`):

| Setting                                           | Managed mode                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pin set and valid                                 | Signed trust documents required                                                                                                                                                                                                                                       |
| Pin set but malformed                             | Startup error, even with `GATEWAY_ALLOW_UNSIGNED_TRUST=true`                                                                                                                                                                                                          |
| Pin unset                                         | Startup error `GATEWAY_CONFIG_TRUST_ANCHOR is required: …` (fail closed)                                                                                                                                                                                              |
| Pin unset and `GATEWAY_ALLOW_UNSIGNED_TRUST=true` | Debug builds only, and only together with `GATEWAY_ALLOW_INSECURE_OIDC=true` (otherwise a startup error); unsigned documents are then accepted with a startup warning (`build_token_trust`, `src/server.rs`). Release builds always refuse it. Local development only |

Static mode does not read either variable.

**Key rotation.** Promoting the next config-signing key in the console does not break a gateway pinned to the old key: the console sends the endorsement chain of its newest keys (at most 4 links, `MAX_CHAIN_LINKS` in `packages/admin-console/src/lib/server/config-signing-keys.ts`; the gateway accepts up to 8), and a running gateway also rolls its working anchor forward. After promoting, update `GATEWAY_CONFIG_TRUST_ANCHOR` to the new pin. **Re-pinning is how an old key is revoked:** a running gateway keeps trusting its pinned key, and any key reachable from it through an endorsement chain, until the pin changes. After a suspected key compromise, update the pin on every gateway immediately. A restarted gateway starts again from its pin, and once the pinned key is no longer endorsed by a link the console still sends, it refuses every document.

**Staleness.** When a sync fails and the console has not confirmed the trust set for over an hour (`STALE_TRUST_THRESHOLD`, `src/trusted_issuers/sync.rs`), the gateway logs at `ERROR` ("token trust has not been confirmed by the admin console for over an hour …") instead of `WARN`. It still serves the last-known-good set; alert on that log line or on the gauge `gateway_token_trust_confirmed_age_seconds` on the metrics listener (see **Metrics exposure**).

**Gateway side.** `src/trusted_issuers/model.rs` parses the document strictly (unknown fields rejected; at most 16 issuers, 32 keys, 64 audiences, 256 KiB). An unchanged `revision` on a complete set is a no-op; a degraded set is rebuilt on every poll, and degraded polls run every `min(interval, 30 s)`. A fetch or parse failure keeps the last-known-good set. The enterprise discovery document is resolved per OIDC Discovery §4.3 (`src/trusted_issuers/discovery.rs`): the `issuer` must equal the discovery URL minus `/.well-known/openid-configuration`, Entra `{tenantid}` templates are rejected, and `jwks_uri` must be https in release builds. An unreachable IdP keeps its previous resolution with the new settings, or is skipped and retried on the next poll; the set is then marked degraded. It never blocks the console issuer or the removal of an issuer. An IdP that resolves to the console's own issuer is skipped. Remote keys are cached per issuer (`src/trusted_issuers/jwks_cache.rs`): single-flight loads, 10 s back-off after a failure, unknown-`kid` refresh at most once per 60 s, keys refreshed after 1 h, and stale keys kept while the IdP is down.

**Verification** (`JwtVerifier::verify`, `src/auth.rs`). The verifier reads the unverified `iss` and exact-matches it against the trusted set; an unknown issuer is refused with no outbound fetch. The matched issuer's own keys, audiences and claim mapping apply. Algorithms are limited to the key's family and, when the key declares `alg`, to that algorithm alone; encryption keys (`use: enc`) are refused. The issuer's allowed client ids and required claims are then checked. Before any trust set is loaded, or when an IdP's keys cannot be fetched, the gateway answers **503** `identity_resolution_unavailable` so clients do not loop back to sign-in; every other failure is **401**. Static mode now also answers 503, not 401, when discovery or JWKS cannot be fetched. Static mode resolves `GATEWAY_OIDC_DISCOVERY_URL` through the same `trusted_issuers::discovery::resolve` (issuer equality, no templated issuer, https `jwks_uri` in release builds, 256 KiB cap); when `GATEWAY_OIDC_ISSUER` is also set, the document must name exactly that issuer, so the discovery URL must be `{GATEWAY_OIDC_ISSUER}/.well-known/openid-configuration`. The identity client (`identity_http_client`, `src/auth.rs`) never follows redirects, so discovery, JWKS, trusted-issuer and revocation-feed documents come only from the URL that was configured.

**Early trust refresh for a refused token.** The trusted issuer set changes at the console the moment an administrator adds, changes or removes the identity provider, but a gateway only sees it at its next sync, up to 30 seconds later. Before, every legitimate token the new settings admit was refused in that window: after the identity provider was removed, every engine and WebUI token from the console's local issuer answered `401` with `jwt client is not admitted for its issuer`, because the old set still listed only the console's own clients for that issuer. Now, when a token is refused only because its issuer is not in the installed set or its client is not admitted for its issuer, `JwtVerifier::verify` (`src/auth.rs`) asks the trusted issuer sync for the same rate-limited early refresh that device certificates from an unknown signer use (`ConsoleAnchor::refreshed_for_refused_token`, `src/trusted_issuers/anchor.rs`; the verifier gets the anchor through `JwtVerifier::refreshing_trust_through` in `build_token_trust`, `src/server.rs`). It waits up to 5 seconds for that fetch (`REFUSED_TOKEN_REFRESH_WAIT`) and, only when a new set was installed, checks the token once more against it; otherwise the first refusal stands. A token the console no longer trusts is still refused with the same answer as before (`401`, `token_untrusted` for an unknown issuer, `unauthorized` for a client that is not admitted).

- **Cost bound.** Early refreshes stay at one per second for the whole gateway, shared with the device certificate path (`REFUSED_TOKEN_REFRESH_INTERVAL`), so tokens naming made-up issuers cost the console at most one trust fetch a second; a refusal inside that second waits for the refresh already running, or is checked against the set it installed. At most 16 refused tokens wait at once (`MAX_REFUSED_TOKEN_WAITERS`), in a pool of their own, so they never take a device certificate's place; a token past the cap is refused at once as before. A console `Retry-After` is honoured, and static trust (no sync) never waits. An unchanged document installs nothing, so no second check runs.
- **Scope.** Only the issuer and client checks refresh: they are the ones an identity provider change moves. A bad signature, an expired token, a missing required claim and the session policy (`require_auth_time`, absolute timeout) refuse at once as before; a changed session policy still reaches the gateway at its next sync.
- **Tests.** `src/trusted_issuers/refused_token_refresh_tests.rs`: a client refused by a stale set is admitted once the early refresh installs the console's new set; a client the console still does not admit and an issuer the console removed are still refused after the refresh; an issuer added at the console is trusted without waiting for the next poll; refusals inside the interval ask the console once; without a sync nothing waits. `src/trusted_issuers/anchor.rs`: refused tokens wait in their own pool and are released by the refresh, and never wait without a sync.

#### Absolute session timeout (ASVS 5.0 V7.3.2)

The gateway enforces the deployment's agent absolute session lifetime on bearers that carry the OIDC `auth_time` claim, so a still-valid ID token cannot be used directly against the gateway after the Ellmgate engine has locked the session (engine side: `packages/ellmgate-engine/README.md`, "Managed sign-in session timeouts"). Ellmgate supports every enterprise identity provider, and some cannot put `auth_time` in their tokens, so whether a bearer may _lack_ `auth_time` is decided per trusted issuer, from the console's assurance for that issuer.

- **Source of the values.** The signed trust document carries `session_policy: {"absolute_timeout_hours": 0..720}` and, on every issuer entry, `require_auth_time: bool`. Both are built by `buildTrustedIssuers` (`packages/admin-console/src/lib/server/gateway-trusted-issuers.ts`) and covered by the `revision` and the signature. The route reads both through `readDeploymentSessionPolicy` (`packages/admin-console/src/lib/server/gateway-session-policy.ts`).
  - `absolute_timeout_hours` is the deployment tenant's `tenant.agent_absolute_timeout_hours`. Before a deployment tenant exists, and for a stored value outside 0–720, the console sends 24 (an unusable stored value is logged and never becomes "disabled"). If the tenant row cannot be read, the route answers 500 and the gateway keeps its last-known-good set.
  - The `local` issuer always has `require_auth_time: true`: the console issues `auth_time` on every token and refuses a refresh grant without it (`packages/admin-console/src/routes/api/oidc/token/+server.ts`).
  - The `enterprise` issuer has `require_auth_time: true` only when the console's stored agent session assurance for that issuer is `idp_auth_time`, or strict mode is on for it (`AgentSessionAssurance.readDeployment(<issuer>)`, `packages/admin-console/src/lib/server/agent-session-assurance.ts`, tenant column `agent_session_assurance_issuers`, keyed by the bearers' `iss`). `engine_tracked`, unknown and not yet observed all send `false`. Console-issued sign-ins never count for the identity provider, so a local sign-in before the provider was set up cannot make the gateway refuse the provider's tokens without `auth_time`.
- **Gateway side.** `src/trusted_issuers/model.rs` parses both strictly: `absolute_timeout_hours` is an unsigned integer up to 720; `require_auth_time` is a boolean on each issuer that defaults to `false` when absent; unknown members, a string or a `null` reject the whole document. `TrustSync` installs the policy with the issuer set (`TrustedIssuerSet::with_session_policy`, and it also reinstalls when only the policy differs from the installed one) and sets each entry's requirement (`TrustedIssuer::requiring_auth_time`, `src/trusted_issuers/sync.rs`). A changed requirement arrives with a new `revision`, because the console hashes the issuer list. A document without `session_policy`, the time before the first sync, and static mode (`GATEWAY_OIDC_ISSUER` / `GATEWAY_OIDC_DISCOVERY_URL`) apply 24 h, and issuers without the flag do not require `auth_time`, so no identity provider is locked out by a missing claim. `0` disables the check only when the console explicitly sends `0`.
- **Check.** `JwtVerifier::verify_session` (`src/auth.rs`) runs after signature, issuer, audience and expiry verification, in both bearer paths (the `AuthedUser` extractor and `AuthContext`, `src/auth_context.rs`). `verify` records the requirement of the issuer whose keys verified the bearer (`VerifiedToken::require_auth_time`). `admit_session` first resolves the tenant from the token, so a foreign-tenant bearer is refused for its tenant (`401`) before any session verdict. It then calls `SessionPolicy::evaluate` (`src/session_policy.rs`) with the token's `auth_time` (`EllmgateClaims::auth_time`, whole seconds only; a string, fraction, boolean or `null` counts as absent) and that issuer's requirement:

| Bearer                                                            | Answer                                                                                                                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Timeout disabled (`0`)                                            | Admitted                                                                                                                                                                              |
| No whole-number `auth_time`, issuer `require_auth_time` `true`    | `401` `x-ellmgate-error-code: reauthentication_required`, body `{"code":"reauthentication_required","message":"Sign in again so your organisation's session limits can be applied."}` |
| No whole-number `auth_time`, issuer `require_auth_time` `false`   | Admitted (engine-tracked assurance, see below)                                                                                                                                        |
| `now - auth_time` greater than the timeout plus 30 s (any issuer) | `401` `x-ellmgate-error-code: session_expired`, body `{"code":"session_expired","message":"Your session has expired. Sign in again to continue.","reason":"absolute"}`                |
| `auth_time` more than 30 s ahead of the gateway clock             | `401` `unauthenticated` (a signer asserting a future authentication is not trusted; the engine instead clamps it to now)                                                              |
| Otherwise                                                         | Admitted                                                                                                                                                                              |

Both session bodies are the engine's shape on both wire formats (native and OpenAI-compatible) and carry `Cache-Control: no-store` (`TokenRejection::session_body`, `packages/gateway/crates/core/src/error.rs`). Clients react as they do to the engine: sign in interactively with `prompt=login` and `max_age=0`, and request `auth_time` on every sign-in.

- **Residual: engine-tracked assurance.** For an issuer with `require_auth_time` `false`, a bearer without `auth_time` gives the gateway no way to tell how old the authentication is. Its absolute timeout relies on the engine (which tracks the session from the interactive sign-in) and on the clients dropping the bearer when it locks; a bearer extracted from a device is then bounded at the gateway only by its `exp`. Bearers that do carry `auth_time` are always checked, whatever the issuer's requirement.
- **Residual: stale assurance.** The enterprise requirement follows the stored assurance. If an identity provider stops sending `auth_time` while the stored value is still `idp_auth_time`, its bearers are refused with `reauthentication_required` until the console records the new observation and the next trust poll installs it.
- **Clock skew.** The tolerance is `CLOCK_SKEW_SECONDS` (30 s, `src/auth.rs`), the same leeway used for `exp`, `nbf` and `iat`. A session therefore lasts at most the timeout plus 30 s at the gateway; keep gateway and identity provider clocks NTP-synchronised.
- **Propagation.** A changed timeout or assurance reaches a running gateway at its next trust poll (`GATEWAY_TRUST_SYNC_INTERVAL_SECS`, default 30 s).
- **Residual: idle timeout.** The agent idle timeout is not enforced by the gateway. Measuring inactivity needs per-session state the stateless bearer check does not have, and gateway traffic (model calls during an agent turn) is not user activity. The engine is the only enforcement point for idle expiry; after it locks it drops the bearer and stops sending gateway requests. A caller that extracts a bearer from a device and calls the gateway directly is bounded only by the absolute timeout (when the bearer carries `auth_time`) and the token's `exp`.
- **Tests.**
  - `src/session_policy_tests.rs`: default, explicit zero, boundary at timeout plus skew in both modes, hours, missing `auth_time` required and not required, present `auth_time` enforced when not required, future `auth_time`, range.
  - `src/auth_tests.rs` (`admit_session` with minted bearers):
    - within, past and default timeouts; explicit zero;
    - string and fractional `auth_time`;
    - the requirement follows the verifying issuer: a console bearer without `auth_time` is refused while an enterprise bearer from an issuer without the requirement is admitted, and a stale enterprise bearer still expires;
    - an enterprise issuer with the requirement refuses a missing `auth_time` and admits a fresh one;
    - foreign-tenant negative controls;
    - the `401` status, header, body and `no-store` over a real router on both wire formats, and admission over the router when not required.
  - `src/trusted_issuers/session_policy_wire_tests.rs`: policy absent, `8`, `0`, `721`, `-1`, unknown member (including a policy-level `require_auth_time`), empty object; issuer `require_auth_time` absent, `true`, `false`, string, `null` and number.
  - `src/trusted_issuers/sync_tests.rs`: `a_changed_session_policy_is_installed_with_its_document`, `the_issuer_auth_time_requirement_is_installed_from_the_document`.
  - `crates/core/src/error_tests.rs` and `crates/core/src/auth.rs`: `auth_time_is_read_only_as_whole_seconds`.
  - Console: `gateway-trusted-issuers.test.ts`, `gateway-session-policy.test.ts` (each stored assurance value), `routes/internal/v1/gateway/trusted-issuers/server.test.ts`.

#### Credential version and epoch (password change, disable, suspension)

A local password change, an administrator disabling a user, a suspension and an integration-key auto-disable raise the user's credential version in the admin console (`user.credential_version`), and write `user.tokens_valid_after` for IdP-issued and delegated tokens. The gateway verifies bearers itself, so it learns about these changes from the signed revocation feed and refuses older tokens without a per-request call to the console. The shared contract (claim name `cv`, entry shape, decision rules and vectors) is `packages/platform-core/src/auth/credential-version.ts` and `packages/platform-core/test/fixtures/auth/credential-version.json`, described in [the Ellmgate documentation](https://docs.ellmgate.ai).

- **Feed.** The console adds one `user_credentials` entry per change to feed v2 for every gateway (`userId`, `credentialVersion`, `tokensValidAfter` as a whole-second UTC instant or `null`, `revokedAt`). No capability gates the kind and the page carries no marker for it. The entry is parsed in `src/revocation_feed/model.rs`; a page with a malformed entry is refused whole, like any other entry.
- **Map.** `CredentialEpochs` (`src/revocation_feed/credential_epochs.rs`) keeps, per console user id, the newest version, the newest epoch and the change time. A newer entry never moves a value back. Entries expire with the rest of the feed, 25 hours after the change (`RETENTION_SECONDS`, 90,000 s). The map holds at most 100,000 users (`MAX_CREDENTIAL_EPOCHS`, about 12 MB at most: the hash map plus a `BTreeSet` ordered by change time, so finding the oldest change is `O(log n)` under the write lock instead of a scan); the bound is a count, so the longer retention does not raise it. When it is full, expired entries are pruned first; only then is the oldest change evicted, and an incoming change older than every kept one is dropped. Each eviction counts in `gateway_credential_epoch_evictions_total`; a dropped incoming change does not. An evicted or dropped change is not forgotten silently: the map keeps an **eviction floor**, the newest change time among every change it evicted or dropped (`eviction_floor`). For a user the map holds no entry for, a token whose issue time is at or before the floor is refused with `reauthentication_required`; so is a token without an issue time. The issue time is `iat` (or `nbf`), and `auth_time` for a delegated token. The gateway can no longer tell whether that user's change was among those lost. A user with an entry is judged by that entry alone. The floor clears once it leaves the retention window. Under overflow this fails closed: users with no recent change whose tokens predate the floor sign in again. While a floor is live, bot delegations for users whose last interactive sign-in is at or before the floor are refused until they sign in again, because a delegated token is judged by `auth_time`. The floor, in Unix seconds, is the gauge `gateway_credential_epoch_eviction_floor_seconds` (0 when there is none) on the metrics listener (see **Metrics exposure**); readiness never reports it. Credential entries never count towards the device revocation set's overflow.
- **Check.** `authenticate_bearer` (`src/auth.rs`) runs after the token is verified and the principal is resolved, for every JWT on every route (the gate (`routes::enforce_enterprise`) and the `AuthedUser` extractor). The console user id the principal resolves to is the key, so console-issued and IdP-issued tokens of the same person share one entry.
  - A console-issued token (issuer is the console, not delegated) is refused when its `cv` is older than the newest version the gateway has seen. A missing `cv` counts as `0`; a malformed one (not a whole number from 0 to 2^53 - 1) is refused once a version is known. A `cv` newer than the gateway has seen is accepted, because the feed may lag the console (the follower rule).
  - An IdP token is refused when `iat < tokensValidAfter` in whole seconds, with no flooring. A token without `iat` is judged by its `nbf` (`EllmgateClaims::issued_at` in `crates/core/src/auth.rs`); a token with neither never gets this far (see the lifetime cap below).
  - A delegated bot token is judged by `auth_time` (the user's sign-in the delegation rests on), falling back to `iat`. The console re-mints a delegated token from a cached delegation with a fresh `iat`, so `iat` alone would admit a re-minted token whose underlying sign-in predates the change (`presented_credential` in `src/auth.rs`).
  - A user with no entry is admitted.
  - The refusal is `401` with code `reauthentication_required` (`TokenRejection::ReauthenticationRequired`), on both wire formats. Each refusal counts in `gateway_credential_epoch_refusals_total` and logs `event=credential_epoch` with the token kind only, never a user id.
- **Propagation delay.** With a healthy feed, a change is enforced within one poll: 30 s (`pollIntervalSeconds`) plus up to 20% jitter, so **36 s worst case** after the console commits the change, on every replica independently. A replica that restarts replays the last 25 hours (`since`, the retention window) before its first sync; the console accepts a `since` up to 26 hours old (`MAX_SINCE_AGE_SECONDS`), so the replay never falls back to a full-history start. While the feed is failing, the last known entries stay in force and new changes wait for the next successful poll (retries back off to at most 120 s after the console is back).
- **Missing data keeps today's ceiling.** If the gateway does not consume the feed (static OIDC mode, `GATEWAY_ALLOW_UNSIGNED_TRUST`, or managed trust without `GATEWAY_CONFIG_TRUST_ANCHOR`), or has not synced yet, every token is admitted as before and the token lifetime is the limit (an hour for console tokens). This never fails requests and never withdraws readiness. It is visible as the gauge `gateway_credential_epochs_enforced` (1 only when the feed is fresh) on the metrics listener. `gateway_credential_epoch_entries` reports the map size.
- **Token lifetime cap and the retention invariant.** Every JWT, console, IdP or delegated, whose `exp - iat` exceeds 24 hours (`MAX_TOKEN_LIFETIME_SECONDS`) is refused with `401` and code `token_lifetime_exceeded` (`TokenRejection::LifetimeExceeded`, also in `x-ellmgate-error-code`); a token without `iat` is measured from its `nbf`, and a token with neither is refused with the same code, because its lifetime cannot be bounded (`lifetime_admitted` in `src/auth.rs`). Waiting until such a token is close to expiry no longer gets it admitted. This keeps the invariant **retention ≥ maximum token lifetime + 2 × clock skew + propagation**: 90,000 s ≥ 86,400 s + 2 × 30 s + 120 s (`STALE_AFTER_SECONDS`, the point at which the feed counts as stale). It is checked at compile time in `src/revocation_feed/store.rs`, so a token issued before a change has always expired before the gateway forgets the change. Console tokens live at most an hour and are unaffected; an IdP configured to issue access tokens for longer than 24 hours must be shortened.
- **Limits.** A disabled or suspended SSO user is refused anyway by the active-user check, independent of the feed. The IdP epoch is rounded up to the next second, so a token issued in the same second as the change, just after it, is refused once and the client signs in again.
- **Tests.** `src/revocation_feed/credential_epochs_tests.rs` (refusal, acceptance, other users, missing data, the follower and IdP vectors from the shared fixture, retention, the memory bound and eviction order, the eviction floor (evicted and dropped changes, unknown users, kept users, clearing after retention, the gauge), state labels and metrics), `src/auth_credential_epoch_tests.rs` (console and IdP tokens through `authenticate_bearer`; delegated tokens judged by `auth_time`, a re-minted one from an older sign-in, and the `iat` fallback, with the verifier given the Enterprise bot admission through `with_auth_extension`), `src/auth_lifetime_tests.rs` (the 24-hour cap for IdP and console tokens, `nbf` in place of `iat`, refusal without either, and the retention invariant), `src/revocation_feed/model_tests.rs` (the shared entry and page fixtures) and `src/revocation_feed/consumer_tests.rs` (a signed page is enforced; a console without the entries reports `unsupported`). They run in the Community crate.

**Readiness.** `GET /ready` (`src/routes/health.rs`) answers `200 {"status":"ok"}`, or `503 {"status":"unavailable","dependency":"<name>"}` with `Retry-After: 5`. The body names the failing dependency and never why it failed. The checks run in this order: `draining` while the gateway shuts down; `revocation_feed` with managed trust pinned by `GATEWAY_CONFIG_TRUST_ANCHOR` (the only mode that consumes the revocation feed) until the feed consumer has applied its first verified page, so a new replica is not put into rotation while every request carrying device headers would get `503 device_check_unavailable` (`src/revocation_feed/readiness.rs`); `database` when Postgres does not answer `SELECT 1`; and `identity` until token trust is loaded. The feed wait is bounded at 180 s (`FIRST_SYNC_GRACE_SECONDS`): after that the replica reports ready and device checks keep failing closed with 503 until the feed syncs, so a console outage at boot cannot hold every replica out of rotation and stop traffic that never needs the feed. Once the first sync has happened, a stale or overflowed feed never withdraws readiness (device checks handle those). Static OIDC mode and `GATEWAY_ALLOW_UNSIGNED_TRUST` do not run the consumer. `GET /health` (liveness) always answers `200 {"status":"ok"}` and never depends on the feed. The trust and feed detail that readiness does not show are gauges on the metrics listener: `gateway_token_trust_loaded`, `gateway_token_trust_complete`, `gateway_token_trust_confirmed_age_seconds` and `gateway_revocation_feed_state{state="not_consumed"|"synced"|"awaiting_first_sync"|"grace_elapsed"}`, beside the credential epoch gauges above.

**Upgrade order.** Upgrade the admin console first, then every gateway replica, in the same release window. The gateway rejects a document with unknown fields and keeps its last-known-good set, so a replica still on an older release keeps serving that set (the `gateway_token_trust_confirmed_age_seconds` gauge grows and the hourly staleness `ERROR` fires) until it is upgraded; a gateway older than the `session_policy` field is in that state from the moment the console is upgraded, so upgrade the gateways straight after the console. A newer gateway accepts a document from an older console and applies the 24 h default without requiring `auth_time` from any issuer.

**Open items (not done).**

- Google's issuer alias `accounts.google.com` (without `https://`) is not accepted.
- Entra v1 tokens (issuer `https://sts.windows.net/<tenant>/`) are not accepted. Set `accessTokenAcceptedVersion` to 2 in the app manifest.
- Retired config-signing private keys stay in the console database (`config_signing_key.private_key_enc`), and a promoted key does not revoke its predecessor: only re-pinning the gateway does.
- The gateway does not persist the anchor it rolled forward to. After more than 4 promotions without a re-pin, a restarted gateway refuses every document and serves 503.
- There is no hard staleness ceiling: a gateway that cannot reach the console keeps its last-known-good set and only logs at ERROR (by design; alert on it or on the `gateway_token_trust_confirmed_age_seconds` gauge).

### Development-only security switches

`GATEWAY_OIDC_ALLOW_NO_AUDIENCE`, `GATEWAY_OIDC_ALLOW_NO_ISSUER` and `GATEWAY_ALLOW_SUPERUSER_DB` each turn off a core control (audience validation, issuer pinning, RLS enforcement through a non-superuser database role). They are honoured only in debug builds. A release build that sees any of them refuses to start and names the variable (`dev_security_switches_from` in `src/config.rs`); no other setting, `GATEWAY_ALLOW_INSECURE_OIDC` included, unlocks them. `GATEWAY_ALLOW_UNSIGNED_TRUST` follows the same rule (`trust_verification_from`). Never set these in a real deployment.

### Test clock (`test-clock` feature, conformance builds only)

Every clock read that decides a gateway control goes through one clock, `crate::clock` (`gateway_core::clock`, `crates/core/src/clock.rs`: `now()`, `unix_now()`, `unix_now_i64()`, `system_time()`). It is the system clock by default. What reads it:

- Access tokens: `exp` and `nbf` (with the 30 second skew; the `jsonwebtoken` library's own expiry checks are off so the gateway clock decides, `token_is_current` in `src/auth.rs`), `iat` not too far ahead, the token lifetime cap, the session absolute and idle timeout (`admit_session`) and the credential epoch feed.
- DPoP proof `iat` (`src/dpop.rs`), device assertions and heartbeats (`src/device_assertion/`), the revocation feed and its readiness (`src/revocation_feed/consumer.rs`, `src/routes/health.rs`) and the trusted issuer document (`src/trusted_issuers/source.rs`).
- Rate limit windows (`src/ratelimit.rs`), share link expiry (`src/routes/shared.rs`), the session retention sweep (`src/session_retention.rs`), the MCP governance observe expiry (`src/routes/chat/prepare.rs`, `pre_dispatch_gates.rs`), quota `blockedUntil` retry times (`crates/core/src/error.rs`), client event times and the `occurredAt` of usage records (`crates/core/src/usage_meter.rs`, `provisional_usage.rs`, `src/routes/chat/stream_accounting.rs`, `src/routes/embeddings.rs`, `src/session_compaction_summary.rs`), so the console counts usage in the period its own moved clock is in.

`clock::wall::now()` is the system clock and is used only for the entitlement token (`crates/core/src/entitlement.rs`), which the activation server signs on its own clock; the console does not move licence times either. Provider access token caches and upstream `Retry-After` dates stay on the system clock.

Built with `--features test-clock`, the clock adds an offset read from the file named by `ELLMGATE_TEST_CLOCK_OFFSET_FILE`, the same convention as the console and the engine (see [Control conformance](https://docs.ellmgate.ai)). The gateway accepts the file only when it resolves, after following links, inside the folder the gateway started in (its working directory, which is the stack state folder for the conformance harness); anywhere else, the folder itself, or a working directory it cannot resolve means no offset and one `test_clock_offset_ignored` warning (`Reading::OutsideStateFolder` in `crates/core/src/clock.rs`). The file holds one non-negative whole number of milliseconds, surrounding whitespace allowed. The file is read on every clock read with no cache, so a driver can move time while the gateway runs; write it by replacing it (a temporary file, then a rename). An unset or empty variable or a missing file means no offset; malformed, negative or unreadable content means no offset and one warning each time the file turns bad (`test_clock_offset_ignored`), never a crash; a value above 3,652 days is held at that cap with a warning. Each new offset is logged once (`test_clock_offset`). Move the console, gateway and engine together: the console signs token times and the engine signs proof times on their moved clocks, and the gateway checks them on its own.

- Without the feature the offset reader is not compiled and the clock is `SystemTime::now()` (`#[cfg(feature = "test-clock")] pub mod test_clock`, `src/clock_source_tests.rs`).
- The feature refuses to build with a release profile, whatever debug assertions are set to: both `build.rs` and `crates/core/build.rs` fail the build through `crates/core/build_guard.rs` when `CARGO_FEATURE_TEST_CLOCK` is set and `PROFILE` is not `debug`. The clock module also carries `#[cfg(all(feature = "test-clock", not(debug_assertions), not(test)))] compile_error!`, like `insecure-test-storage`, so a profile that turns debug assertions off (a custom profile inheriting from `dev`, for example) cannot build it either; `crates/core/src/build_guard_tests.rs` pins that the guard stays in the module. The Enterprise gateway crate forwards the feature (built with `--features test-clock`), so the same guards refuse it there. `tests/test_clock_release_guard.rs` runs `cargo check --release --features test-clock` on both crates and expects that failure (it uses its own target folder under `CARGO_TARGET_TMPDIR`, about 750 MB).
- `src/clock_source_tests.rs` refuses a direct `Utc::now()` or `SystemTime::now()` in the files above.
- The control conformance harness builds the gateway with the feature whenever the crate declares it (`packages/control-conformance/src/stack/features.ts`).
- Not moved yet: MCP OAuth transactions and MCP credential expiry read the system clock and the database `now()` directly (`src/routes/mcp_oauth/`, `src/mcp_credentials/`), and the web service reads the system clock (`src/web/`). Integration key expiry and rotation overlap and token limit and budget periods are decided by the console on its own clock.

### Tests that read the gateway's own logs

Tests that assert on what the gateway logs run in their own test binary, `tests/log_capture/` (`cargo test --test log_capture`), never in the library's unit test binary. The capture installs one global tracing subscriber (`tests/log_capture/capture.rs`), and a callsite whose interest was cached before that install, by a test thread that registered it at the same moment, could stay silent for the rest of the run. In this binary every test calls `install()` before anything else runs, so no callsite can register before the subscriber exists; `every_test_in_this_binary_installs_the_capture_before_anything_else_runs` checks that each test starts that way, and `many_parallel_first_captures_each_record_every_event_from_shared_callsites` runs 32 threads at a time through their first capture against shared callsites. Each capture records only its own thread's events. The internals these tests drive are reachable only with the `testing` feature: `shutdown::testing` (signal sources and the forced-exit hook), `routes::chat::testing` (one provider stream open), `device_assertion::test_support` and `trusted_issuers::test_signer` (device certificates and assertions). `cargo test --workspace` in the gateway CI job runs the binary with the rest.

### Transport policy

Outside explicit development, the Gateway requires TLS on its public and metrics listeners, verified TLS to PostgreSQL and Redis, and HTTPS for Console, identity provider, provider, MCP, search and web requests. Proxies also require HTTPS, including when forwarding an HTTPS destination. Configure both listener certificate/key pairs and `sslmode=verify-full` on the database URL. Private network addresses and loopback do not waive this policy (`crates/core/src/transport_policy.rs`, `src/inbound_tls.rs`, `src/metrics_listener.rs`, `src/outbound/`).

Plaintext requires a debug build with `ELLMGATE_ENV=development`; `NODE_ENV=production` vetoes this exception. Missing or other mode values use the secure policy. The older `GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL`, `GATEWAY_ALLOW_INSECURE_OIDC`, and `GATEWAY_ALLOW_HTTP_PROVIDER_HOSTS` switches only apply inside this development mode. Console HTTP still needs its corresponding explicit switch. Release builds cannot enable plaintext through these settings.

Set `GATEWAY_ADMIN_CONSOLE_URL` to an HTTPS origin. Certificate and hostname verification remain enabled. Gateway PostgreSQL uses SQLx's `verify-full` mode, but a supplied database CA is added to SQLx's built-in roots; it is not an exclusive private-CA trust store.

Local HTTP fixture suites must explicitly set `ELLMGATE_ENV=development`, for example `ELLMGATE_ENV=development cargo test --locked --workspace`. Production-policy tests independently exercise refusal paths. This implementation does not establish certificate issuance, renewal or deployed connection coverage.

### Sender-constrained access tokens (RFC 9449)

`Authorization` carries exactly one credential under the `Bearer` or the `DPoP`
scheme (case-insensitive; `src/request_facts.rs` `presented_token`). Right after
the signature and claims are verified, `sender_constraint::admit`
(`src/sender_constraint.rs`, called from `authenticate_access_token` in
`src/auth.rs`) applies RFC 9449 section 7 to every access token on every route:

| Token                   | `Authorization: Bearer`                                         | `Authorization: DPoP`                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no `cnf` claim          | admitted; a `DPoP` header beside it is `401 invalid_dpop_proof` | `401 invalid_token`                                                                                                                                                                                                                                                                                                                                   |
| `cnf` with only `jkt`   | `401 invalid_token`                                             | exactly one `DPoP` proof (`dpop+jwt`, ES256 with an EC P-256 key or EdDSA with an Ed25519 key, `htm`, `htu`, `iat` within 60 s, single-use `jti`, `ath` of this token); its RFC 7638 key thumbprint must equal `cnf.jkt`, otherwise `401 invalid_token`. A missing or invalid proof is `401 invalid_dpop_proof`; an unreachable replay cache is `503` |
| any other `cnf` content | `401 invalid_token`                                             | `401 invalid_token`                                                                                                                                                                                                                                                                                                                                   |

Integration access keys are accepted under `Bearer` only; under `DPoP` they are
`401 invalid_token`. Every refusal carries
`WWW-Authenticate: DPoP error="invalid_token"` (or `"invalid_dpop_proof"`)
`, algs="ES256 EdDSA"` and the same value as its house error code and
`x-ellmgate-error-code` (`TokenRejection::DpopBindingInvalid` and
`TokenRejection::DpopProofInvalid` in `crates/core/src/error.rs`). The `htu` is
rebuilt from the externally visible origin, as below. The tokens bound this way
today are the console-issued Enterprise bot delegations; the bot host sends them
as `Authorization: DPoP` with a proof signed by the replica key.

### Device proof for bearer tokens

`device_proof::enforce` (`src/device_proof.rs`) runs in the gate
(`routes::enforce_enterprise`) for every non-integration caller that presents
its access token under `Bearer` (the engine and the WebUI). There is no
optional mode and no setting that turns it off.

- The request carries exactly one `x-ellmgate-device-proof` header: a JWT in
  the RFC 9449 proof format (`typ` `dpop+jwt`, ES256 with an EC P-256 key or
  EdDSA with an Ed25519 key, the public key as `jwk`, `htm`, `htu`, `iat`
  within 60 s, a single-use `jti` and the `ath` of this access token), signed
  by the client's device key. The engine keeps an Ed25519 key in its secure
  store; the WebUI keeps a non-extractable P-256 key in IndexedDB.
- A missing, repeated, empty or invalid proof is `401 device_proof_invalid`
  with `WWW-Authenticate: Bearer realm="ellmgate"`
  (`TokenRejection::DeviceProofInvalid` in `crates/core/src/error.rs`); an
  unreachable replay cache is `503`. A `DPoP` header never substitutes for it.
- A verified proof binds the key's RFC 7638 thumbprint to the user
  (`Db::bind_device_key`, table `user_device_keys`) under the cap-5,
  evict-oldest device policy, so a replacement device registers itself and the
  registration is audit-logged.
- A request under the `DPoP` scheme was already verified during authentication
  and sends no device proof. Integration access keys skip the check, and so
  does a console assistant request admitted by its console assertion (below).
  No other caller is exempt.

### Console assistant assertion

The admin console's assistant calls `POST /v1/chat/completions` on behalf of
the signed-in admin without any token of the admin and without a device proof
(`src/console_assertion.rs`, tests in `src/auth_console_assertion_tests.rs`).
The design follows the JWT assertion profile of RFC 7523 as updated by
RFC 10070 (a single audience value naming the receiver) and the explicit typing
of RFC 8725 section 3.11.

- `Authorization: Bearer <CONSOLE_TO_GATEWAY_TOKEN>`, the console's service
  credential, compared in constant time.
- Exactly one `x-ellmgate-console-assertion` header: a JWT with header `typ`
  `console-assertion+jwt`, `alg` `RS256` and a `kid` of the form
  `ca1-<RFC 7638 thumbprint>`, signed by the console assertion key, a key of
  its own that is never the local issuer key that signs access and ID tokens.
  The gateway takes the verification key only from `consoleAssertionKeys` of
  the signed trusted issuer document (see [Token trust](#token-trust)
  above), by `kid`, and the `iss` must still be the console issuer entry
  (`verify_console_assertion` in `src/auth.rs`; any other issuer is refused).
  Key separation holds both ways: an assertion signed by a `local` issuer key
  is refused, and a bearer access or ID token whose `kid` is one of
  `consoleAssertionKeys` (or starts with `ca1-`) is refused. Claims: `iss` (the console issuer), `aud`
  `ellmgate-gateway` as the sole value, `sub` (the admin's user id), `tid`,
  `client_id` `ellmgate-console`, `auth_time` (the admin's sign-in), `cv`
  (their credential version), `iat`, `exp` (at most 60 seconds after `iat`;
  the console uses 30), a single-use `jti`, `htm` (the request method) and
  `htp` (the request path, as the gateway routes it).
- The gateway checks, in order: the route is exactly `POST
/v1/chat/completions` (every other route refuses the assertion), the service
  credential, the signature, type, issuer, audience and times, the method and
  path binding, the session policy (`auth_time` and the absolute timeout), and
  then records the `jti` in Redis (`ibgw:console-assertion:jti:{jti}`, 180 s),
  so a replay is refused. It then resolves the admin as for their own sign-in
  (`principal::resolve_authed_user`) and applies the credential epoch check,
  so that admin's permissions, personas, limits and revocations apply exactly.
- Every refusal is `401` with the generic envelope and a `console_assertion`
  warning naming the outcome; an unreachable replay cache is `503`.
- The caller is `AuthMethod::ConsoleAssertion`. It is not an integration key
  or a service principal: usage, quotas, budgets and audit are the admin's.
  It skips the device proof and the enrolled-device check, because the console
  is a server and holds no device key; the token of an ordinary caller is never
  exempt. An assertion presented as a bearer access token is refused (a
  console token must be `at+jwt`).

`htu` is rebuilt from how the request arrived (`dpop::reconstruct_htu`, called
from `auth_context.rs` `request_htu` and `request_facts.rs` `RequestFacts::read`).
The gateway's own listener is plain HTTP and TLS terminates at a proxy, so the
scheme is `http` unless the direct peer is inside `GATEWAY_TRUSTED_PROXY_CIDRS`
and sends `X-Forwarded-Proto` `http` or `https` (case-insensitive, first value).
The host is `Host`, or a trusted proxy's `X-Forwarded-Host`, falling back to the
URI authority. Forwarded headers from any other peer are ignored, the same rule
`extract_caller_meta` uses for audit attribution, and a scheme the client writes
into the request target (absolute-form or HTTP/2 `:scheme`) is never trusted.
Query and fragment are dropped and default ports normalised (`canonical_htu`).
No configured public URL is involved. A proof signed for
`http://localhost:8787/...` is accepted on a direct request to the gateway at
that address. Behind a TLS proxy, the proxy must be a trusted peer and send
`X-Forwarded-Proto: https` (and `X-Forwarded-Host` when it changes the host);
otherwise proofs signed for the `https` URL fail with `invalid_dpop_proof`.

This follows RFC 9449 section 4.3 (`htu` must match the HTTP URI of the request,
ignoring query and fragment, after RFC 3986 syntax- and scheme-based
normalisation), RFC 9112 section 3.3 (the target URI's scheme is a fixed
configured one or one a trusted outbound gateway supplies, otherwise `https`
over a secured connection and `http` otherwise) and RFC 7239 section 8.1
(forwarded information can be spoofed by any node, the client included, so it is
trusted only from verified proxies).

### Device certificates and Require enrolled device

`device_assertion::enforce` (`src/device_assertion/`) runs in the gate (`routes::enforce_enterprise`)
right after `enforce_dpop`, for every caller. Integration access keys, service
tokens and evaluation runs are not subject to it. Engines that hold a user key
(or a user device enrolment) send `x-ellmgate-device-cert` (a console-signed
certificate, at most one hour) and `x-ellmgate-device-assertion`
(`<ts>.<nonce>.<Ed25519 signature>` over the method, the canonical `htu`, the
bearer's `ath`, the timestamp and the nonce). The gateway verifies the
certificate against the console anchor it accepted with the last trusted-issuers
document (no chain, no first use), the subject against the resolved console
user, the assertion, a single-use nonce in Redis
(`ibgw:devassert:<thumbprint>:<nonce>`, 660 s) and the revocation feed.

| Device headers                                                         | Require enrolled device off                     | Report mode                                                                                             | Enforce mode                                                                                                            |
| ---------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| absent                                                                 | allowed                                         | allowed; counted `would_refuse` unless the bearer's client is exempt                                    | `403 enrolled_device_required`, unless the bearer's verified `azp` and issuer match a signed `(issuer, client_id)` pair |
| valid                                                                  | allowed                                         | allowed; counted `would_refuse` unless `machine_attested` with a fresh attestation or `user_enrollment` | allowed for `machine_attested` with a fresh attestation and for `user_enrollment`; otherwise `403`                      |
| malformed, forged (including an unannounced signer), replayed, expired | `401 device_assertion_invalid`                  | `401 device_assertion_invalid`                                                                          | `401 device_assertion_invalid`                                                                                          |
| revoked enrolment, device key or user key                              | `403 device_revoked`                            | `403 device_revoked`                                                                                    | `403 device_revoked`                                                                                                    |
| only an `htu` mismatch, or a signer announced by the trust document    | allowed and counted (no nonce, no ids recorded) | allowed and counted (no nonce, no ids recorded)                                                         | `401 device_assertion_invalid`                                                                                          |
| Redis down; feed never synced, overflowed or unsupported               | `503 device_check_unavailable`                  | `503 device_check_unavailable`                                                                          | `503 device_check_unavailable`                                                                                          |
| no console anchor (static OIDC, unsigned trust)                        | ignored (`unverifiable`)                        | ignored (`unverifiable`)                                                                                | `503 device_check_unavailable`                                                                                          |

The requirement and the exemption pairs come from the `device_policy` member of
the signed trusted-issuers document. Its optional `mode` is `report` or
`enforce`; absent means `enforce`, so a document from a console that predates
report mode still enforces (`src/device_policy.rs` `PolicyMode`,
`src/trusted_issuers/model.rs` `WireDevicePolicyMode`). The console sends `mode`
only for report, and only once every gateway it has seen in the last ten minutes
advertises `device-policy-report-v1`, because an older gateway refuses a document
that carries it. Report mode never refuses for the policy: everything enforce
would refuse with `enrolled_device_required` is admitted, logged at info with the
reason only and counted as `would_refuse`; faults behave as with the requirement
off. An exempt browser token reaches only the
routes the WebUI and console chat call (`src/device_assertion/exempt_scope.rs`);
MCP inventory and call, declarative plugins, web search, fetch and events,
embeddings, `/v1/responses` and `/v1/models` stay engine-only and answer
`403 enrolled_device_required` to it (counted `would_refuse` in report mode). Community first-party clients are exempt
only for the console's own issuer (`local`), the dedicated Enterprise WebUI
client only for the enterprise IdP (`enterprise`). Every trusted-issuers and
feed poll carries `x-ellmgate-gateway-replica` and
`x-ellmgate-gateway-capabilities` (`src/gateway_identity.rs`). The Community
gateway advertises
`device-assertion-v1,device-policy-report-v1,device-refusal-heartbeat-v1`;
the Enterprise gateway, which installs bot delegation through
`Extensions.bot`, also advertises `bot-delegation-v1`. The console can refuse to
select enforce or report while an older replica is still polling, and lists the
bot host feed entries (`bot_host`, `bot_replica`, `bot_epoch`, `user_offboarded`)
only to gateways that advertise `bot-delegation-v1`; the Community feed parser
still accepts them. Delegated bot tokens (Enterprise bot hosts) come from the
console's own issuer with `azp: ellmgate-bot-host` and the bot-only audience
`ellmgate-gateway-bot`. The Community gateway refuses them with `401` as soon as
it detects one (console issuer plus that `azp`), before any key lookup or
signature check. In the Enterprise build the `BotDelegation` extension
(`gateway-enterprise`) supplies the audience, parses and
admits the delegation and owns the route scope; only the delegation it admits is
attached to the caller (`VerifiedToken.delegation`). Any other token that names
the bot client (`azp` or `client_id` `ellmgate-bot-host`), from an identity
provider, a static issuer or the console without an admitted delegation, is
refused with `401` at authentication, so no route treats it as an ordinary user.
`Delegation::new` bounds every grant (at most 32 tools, 32 MCP servers and
128-character names) whatever admitted it. Admitted tokens are sender-constrained: they are accepted only
under `Authorization: DPoP` with a proof from the replica key named by `cnf.jkt`
(see "Sender-constrained access tokens") and must always carry a device
certificate for that key and a device assertion, whatever Require enrolled
device says, with binding `bot_replica` and an `htu` that carries the canonical
query (`src/device_assertion/canonical_query.rs`). They are refused for a revoked
host or key, when issued at or before the user's offboarding, or for an epoch
older than the newest seen (`src/device_assertion/bot.rs`). They may call only
chat, models and the user's own sessions, and MCP inventory and calls only for
the servers in their `bmcp` claim; every other route answers `403`
(`src/routes/mod.rs` asks `BotDelegation::admits_route`, and a caller without
the extension or without an admitted delegation is always refused). Chat turns
narrow through `src/delegation_scope.rs`: they refuse MCP servers
outside `bmcp`, declarative plugins and per-user-credential servers, and load no
managed server-side tools. A delegated caller sees only sessions its own host
started (`chat_sessions.bot_host_id`, migration `1007`, enforced by row-level
security through `app.bot_host_id`). Only the console's own signed issuer entry
can issue delegations.
Feed pages must echo the request
position in their signed body; upgrade the console before the gateway. The revocation feed (`src/revocation_feed/`)
is consumed only with managed, pinned token trust (`GATEWAY_CONFIG_TRUST_ANCHOR`):
`?since=<now − 25 h>` after a start, then the cursor every
`pollIntervalSeconds`, verified under the console anchor, kept in memory per
replica for 25 hours per entry. A `429` or `503` with `Retry-After` from the
console is waited out exactly, capped at one hour (`src/retry_after.rs`); the
trusted issuer sync and the identity provider discovery and JWKS fetches honour
`Retry-After` the same way. Static OIDC mode and
`GATEWAY_ALLOW_UNSIGNED_TRUST` cannot verify certificates: device headers are
ignored and a startup warning says so. `/ready` waits up to 180 s for the
first verified feed page (see **Readiness** above). Refusals in every mode, and
report-mode admissions that Enforce would refuse, are audited at the console
(`POST /internal/v1/gateway/device-refusals`, `src/device_assertion/audit.rs`):
each record carries the outcome (`refused` or `would_refuse`), the reason, the
issuer kind and client id of the bearer, and the enrolment and user-key ids only
when the certificate signature verified. Records are aggregated per user, device,
reason, outcome and client in 10-minute windows (the first occurrence is posted at
once, repeats as one record with a count when the window closes), at most
`GATEWAY_DEVICE_REFUSAL_AUDIT_MAX_WINDOWS` open windows (default 10,000, 100 to
1,000,000) split over 16 locked shards, a bounded queue of 1,024 and batches of
100; anything over a bound is dropped and counted. A refused record omits
`outcome` and a single occurrence omits `count`. `503 device_check_unavailable` is
never audited. Report mode records `unknown_signer` and `htu_mismatch` as
`would_refuse` because Enforce refuses both. Every 10 minutes and at shutdown the
gateway posts a heartbeat to
`POST /internal/v1/gateway/device-refusals/heartbeats`: its instance id and
version, the reporting version (2), the requests evaluated under the policy by
mode, the refused and would-refuse requests, and the records dropped by cause
(queue full, window cap, failed delivery including `4xx`, `429` and `503`) with
the requests they carried. A heartbeat that cannot be delivered is carried into
the next one with the same `windowStart`, which the console uses to count each window once. The heartbeat names the replica id the gateway sends when it polls, and gateways advertise `device-refusal-heartbeat-v1`, so the console can spot a replica that polls without reporting. The console needs this evidence before it calls report mode safe
to enforce. Upgrade the console before the gateway.
Metrics: `gateway_device_assertion_total{outcome}`,
`gateway_enrolled_device_refused_total{reason, mode}` (`mode` is `enforce` or
`report`; report counts are admissions),
`gateway_device_cert_cache_{hits,misses}_total`,
`gateway_device_refusal_audit_dropped_total`,
`gateway_device_refusal_audit_dropped_requests_total` (requests carried by dropped records),
`gateway_device_refusal_audit_aggregated_total` (repeats folded into an open window),
`gateway_revocation_feed_{failures_total,lag_seconds,entries}`. Design
detail, including the heartbeat and the Report and Enforce parity:
[Per-user device keys](https://docs.ellmgate.ai).

#### Redis response timeout

The shared Redis `ConnectionManager` is built with a 250 ms response timeout and
a 2 s connection timeout (`src/redis_support.rs`, used by `server.rs`). Every
command the gateway sends is O(1) (`SET NX EX`, `INCR`/`EXPIRE`, `GET`/`SET`,
`DEL`) and normally answers in well under 5 ms on the same network, so 250 ms
leaves a wide margin for a busy or briefly paused Redis while bounding how long a
request can hang on a stalled one: without it a blackholed Redis held each `/v1`
request until the TCP stack gave up. A timeout is treated as Redis being
unavailable:

- Rate limits fail closed with `429` (or open, if `GATEWAY_RATE_LIMIT_FAIL_OPEN`
  is set), exactly as when Redis is down.
- The DPoP `jti` replay cache (`redis_support::reserve_once`) answers `503`
  when DPoP is required, instead of the earlier `401` that made clients treat a
  slow Redis as an expired sign-in; in optional DPoP mode the proof is logged and
  the request admitted, as before.
- The device-assertion nonce store answers `503 device_check_unavailable`.

A failover that takes longer than 250 ms per command shows up as these `503`s
and `429`s for its duration, not as hung requests.

#### Metrics exposure

`GET /metrics` is served only on a separate listener, `GATEWAY_METRICS_BIND_ADDR`
(default `127.0.0.1:9464`, `src/metrics_listener.rs`), never on the public port
(`GATEWAY_BIND_ADDR`); the gateway refuses to start when both use the same port.
The public port answers 404 for `/metrics`. The metrics carry no tenant, user,
key or token values, but they do reveal operational facts: request and refusal
counts by reason, device-check outcomes, token trust and revocation feed state,
feed lag and size, and cache behaviour. An attacker who can read them can watch
whether forged or replayed device assertions are being refused. To scrape the
gateway, bind the listener to an address on the monitoring network (for
example `0.0.0.0:9464` inside a container whose port is not published) and
allow only the Prometheus scraper's address at the network policy or security
group. Outside explicit development, every metrics bind requires a serving chain in
`GATEWAY_METRICS_TLS_CERT_FILE` and its private key in
`GATEWAY_METRICS_TLS_KEY_FILE`. Configure the scraper to verify the designated
CA and the certificate's DNS name. The strict Caddy upstream TLS overlay
mounts a dedicated keypair even when metrics stays on loopback.

### Licence gate and entitlement (EGT)

The gateway is fail-closed by default. Its authoritative gate is the admin console `licensed` signal, fetched from the internal endpoint `GET /internal/v1/gateway/license`. The response carries a boolean `licensed` field, true only when the tenant is activated with a `community` or `enterprise` tier and the status is `active` or `grace_period`. `LicenseStatus::is_usable()` (`admin.rs`) requires `licensed == true`, a `community` or `enterprise` tier, and an `active`, `grace`, or `grace_period` status. A console reporting not-licensed denies; an unreachable console denies. The gateway hard-requires `GATEWAY_ADMIN_CONSOLE_URL` at boot, and there is no dev or local bypass in any binary (`LocalAdminClient` and `GATEWAY_ALLOW_LOCAL_ADMIN` have been removed).

As cryptographic defence in depth, the gateway also verifies an activation-server-signed Ed25519 entitlement token when a deployment public key is pinned. The token is carried on `LicenseStatus.entitlement_token` (`admin.rs`). The gateway never authenticates to the activation server itself: it trusts the token solely through the Ed25519 signature against the configured deployment public key. The check runs through `enforce_license` (`src/routes/chat/turn_gates.rs`), which gates roughly 25 route handlers across the authenticated `/v1` surface.

One env var configures the EGT layer:

| Variable                             | Meaning                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `GATEWAY_ENTITLEMENT_PUBLIC_KEY_PEM` | The pinned deployment public key (SPKI PEM). An empty string is treated as absent. |

The PEM parser treats literal `\n` / `\r\n` sequences and surrounding dotenv quotes as newlines, so a quoted `.env` value still verifies after `set -a; source .env` inheritance. A genuinely malformed key still fails closed (`invalid_entitlement` → 403 `license_required`). Do not omit the var to work around a parse failure — that drops the EGT layer.

Verification is `verify_strict` over the base64url payload, plus an `issuedAt` to `expiresAt` validity window parsed as RFC3339. A 60 second clock skew is permitted on both ends: `NotYetValid` when `issuedAt` minus 60s is after now, `Expired` when now minus 60s is after `expiresAt`.

Decision matrix (applied on top of the `licensed` gate, which must already pass):

| Public key | Token   | Outcome                                        |
| ---------- | ------- | ---------------------------------------------- |
| absent     | any     | Allow (the `licensed` signal carries the gate) |
| present    | missing | Deny(`missing_entitlement`)                    |
| present    | invalid | Deny(`invalid_entitlement`)                    |
| present    | valid   | Allow                                          |

When a public key is pinned, a missing or invalid token denies. When no key is pinned, the `licensed` signal alone carries the gate. The claims carry the `tier`, the licensed modules, and features, exposed through `grants_module` and `grants_feature`.

### Wire formats (OpenAI compatibility)

The path alone picks the wire format and the error shape; the credential and request headers never do.

| Route family                                                                 | Format                                                                            |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `POST /v1/chat/completions`                                                  | OpenAI wire: JSON completion when `stream` omitted/false; SSE when `stream: true` |
| `POST /v1/responses`                                                         | OpenAI Responses API (maps to the chat pipeline)                                  |
| `POST /v1/embeddings`, `GET /v1/models`, `GET /v1/models/{provider}/{model}` | OpenAI objects                                                                    |
| `POST /api/v1/sessions/{sessionId}/turns` and every other `/api/v1/*` route  | Ellmgate native (`TurnEvent` SSE frames; house JSON)                              |

Every `/v1/*` route, including an unknown or refused one, answers errors as the OpenAI error object
(`gateway_core::error_family::ErrorFamily::of_path`, `crates/core/src/error_family.rs`):

```json
{ "error": { "message": "...", "type": "...", "param": null, "code": "..." } }
```

Every `/api/v1/*` route answers the house envelope
`{ "error": { "code", "message", "status", "details"?, "retryAfterSeconds"? } }` with
`x-ellmgate-error-code` (`GatewayError::house_error`, `crates/core/src/error_house.rs`). A native quota
refusal carries its limit in `error.details.limit`, a session expiry its reason in `error.details.reason`.
Framework rejections (a JSON body that does not parse, a wrong `Content-Type`, the body limit, an
unknown path) pass through `error_envelope::envelope_errors` (`src/error_envelope.rs`): any error answer
that is not in its route family's shape is rewritten, the house envelope everywhere except under
`/v1/`, which gets the OpenAI error object. A house body on a `/v1/` route keeps its code and message;
any other body is replaced by the generic answer for its status and its text is never echoed. An
uncoded extractor rejection (a body that does not parse, a body that parses but breaks the request
schema, which axum answers 422, or a malformed path or query parameter) becomes
`400 invalid_request` with one issue at path `""` and the fixed text "The request could not be
read", never the parser's text. Health probes and the two MCP OAuth browser routes
(`/mcp/oauth/launch/{launchId}` and `/mcp/oauth/callback`) are left alone; any other path under
`/mcp/oauth/` answers the house 404. The browser routes answer their own HTML refusal page
(`400 invalid_request`) for a malformed launch id or callback query instead of the parser's text.
The metrics listener runs the same middleware. `WWW-Authenticate`, `Retry-After` and `Allow`
survive the rewrite, so an unsupported method answers `405 method_not_allowed` with `Allow`.

### OpenAI compatibility matrix

Reference: [OpenAI OpenAPI spec](https://github.com/openai/openai-openapi). Ellmgate implements a **subset** for integration automation (n8n, LangChain).

| Operation                                                               | Path                                | Status                  | Notes                                                                                                                                                                        |
| ----------------------------------------------------------------------- | ----------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create chat completion                                                  | `POST /v1/chat/completions`         | **Mostly**              | Tool round-trips, `response_format`, `stop`, penalties, `seed`, multimodal (data-URL + SSRF-safe remote `image_url`); `stream: false` default; `provider/model` id extension |
| List models                                                             | `GET /v1/models`                    | **Mostly**              | OpenAI list shape for every caller; includes `created`, `permission`                                                                                                         |
| Retrieve model                                                          | `GET /v1/models/{provider}/{model}` | **Supported**           | OpenAI model object; 404 when not allowlisted                                                                                                                                |
| Create embedding                                                        | `POST /v1/embeddings`               | **Mostly**              | `encoding_format: base64` supported; `provider/model` id or optional `provider_id`; optional `user` (audit metadata only)                                                    |
| Create response                                                         | `POST /v1/responses`                | **Partial**             | Non-streaming subset with `completed_at`, echoed `instructions` / `max_output_tokens`, `tools` / `tool_choice`; see [the Ellmgate documentation](https://docs.ellmgate.ai)   |
| Stored chat / audio / images / files / assistants / batches / org admin | various                             | **Not supported (501)** | Known-unimplemented OpenAI prefixes return `{ error: { code: "not_supported" } }`                                                                                            |

**Chat streaming (`stream: true`):** emits `chat.completion.chunk` with `created`, `model`, `choices[].index`, optional final `usage` when `stream_options.include_usage: true`, incremental OpenAI tool-call argument deltas, reasoning/thinking content in `delta`, initial `delta.role: assistant`, then `[DONE]`. `system_fingerprint` is omitted (OpenAI SDK-tolerant).

**Chat non-streaming (`stream: false` or omitted):** returns `chat.completion` JSON (default per OpenAPI), including `tool_calls` with `finish_reason: "tool_calls"` when the model invokes tools.

**Tool calling:** clients may send assistant `tool_calls` and follow-up `role: "tool"` messages; `tool_choice` (string or structured) is forwarded to OpenAI and Anthropic adapters; non-stream and stream paths emit OpenAI-shaped tool deltas.

**Sampling:** `top_p` is parsed and forwarded to OpenAI and Anthropic adapters. `developer` role messages map to `system`.

**Enterprise middleware errors:** quota, licence, IP allowlist, and rate-limit denials from `enforce_enterprise` follow the route family: OpenAI error objects on `/v1/*`, the house envelope on `/api/v1/*`.

**Ellmgate extensions:** `provider/model` ids, optional `provider_id` on requests, `igk_` integration keys.

Session and message reads tolerate decryption failures (e.g. after `GATEWAY_ENCRYPTION_KEY` rotation): affected rows return fallback text plus `sealed_content_unavailable: true` instead of failing the whole list. Retry/edit on undecryptable history returns `400 session content unavailable`.

**Sealed-content ops (scan / purge / re-seal title):** user endpoints under `/api/v1/sealed-content/*`; there is no operator endpoint for another user's sealed content. All operations emit audit events (`gateway.session_crypto.*`) to admin-console. See [the Ellmgate documentation](https://docs.ellmgate.ai).

`GET /v1/models` returns OpenAI-shaped `{ object: "list", data: [...] }` for every caller. The WebUI model picker reads the native provider list at `GET /api/v1/providers`, which answers `{data: ChatProvider[]}` only.

The native request, reply and turn event types live in `packages/gateway-api-rs`, with the frozen OpenAPI document `contract/openapi.v1.json` and the WebUI's generated Zod ([Gateway native API](https://docs.ellmgate.ai)).

`GET /v1/models/{provider}/{model}` returns a single model object (404 when not allowlisted).

`POST /v1/embeddings` accepts the standard OpenAI body; integration keys use the same auth path as chat.

`POST /v1/responses` accepts `model`, `input` (string or message array), optional `instructions`, `temperature`, `max_output_tokens`, `tools`, and `tool_choice`. **Streaming is not supported** (`stream: true` → 400). Stateful fields (`previous_response_id`, `conversation`) are rejected with 400.

Unimplemented OpenAI families (`/v1/audio/*`, `/v1/images/*`, `/v1/files/*`, `/v1/assistants/*`, legacy `/v1/completions`, etc.) return **501** with OpenAI error `code: "not_supported"` for integration auth.

See [Integration Access Keys](https://docs.ellmgate.ai) for provisioning and n8n setup.

### Outbound HTTP clients at startup

The provider adapters are registered by `providers::registry::build_registry`
(`src/providers/registry.rs`). `ollama` is registered in the OpenAI family
because it speaks the OpenAI wire format; that adapter falls back to
`https://api.openai.com` when a provider has no base URL, and a self-hosted
Ollama always has its base URL set in the admin console. DeepSeek, Vercel AI
Gateway, xAI and Fireworks each get their own default base URL
(`OpenAiProvider::with_default_base_url`) so that a provider configured without
one is sent to that vendor's public host rather than to OpenAI with the
vendor's key. Each adapter's HTTP client
(`providers::common::http_client`), the admin console client
(`HttpAdminClient::new`), the static-trust identity provider client
(`JwtVerifier::new`) and the attachment scanner client
(`attachment_hygiene::build_scanner`) return a `Result`. If one cannot be
built, startup stops with an error naming it (for example `building the
provider HTTP clients`) instead of panicking. The remote image client used for
image URLs is built on first use; if it cannot be built, that request fails
with an internal error. `src/startup_sequence_tests.rs` checks these steps.
Every one of these clients is built from the shared outbound builder, so the
operator proxy and extra CA apply to all of them; see
[Outbound proxy and extra CA](#outbound-proxy-and-extra-ca).

### Outbound: which upstream endpoint a model gets routed to

Everything above is about **client → gateway** compatibility (what a caller
of the gateway can send). Separately, the gateway also has to decide which
endpoint to call on the **upstream provider** — Chat Completions has been
accumulating model-specific restrictions (some models are Responses-only
outright; GPT-5.4+ additionally 400s on tools + reasoning together), while
Responses has grown into a superset with no known gaps for OpenAI's own
catalog.

**`providers/openai.rs` (literal OpenAI traffic): always `/v1/responses`, no
model-based heuristic at all.** `is_openai_direct_host(base)` checks whether
the _resolved base URL_ — not the model id — is `api.openai.com` (or any
`*.openai.com` subdomain). No current OpenAI chat-capable model, from
`gpt-3.5-turbo` through the full
`gpt-5.x`/o-series/codex/computer-use/deep-research catalog, lacks
Responses support (per each model's endpoint-support table on
developers.openai.com). Host identity is the one signal that can never misfire on
a third party's model catalog — this same adapter is shared by every other
OpenAI-wire-compatible vendor registered by `build_registry` in
`src/providers/registry.rs` (groq, cerebras,
mistral, perplexity, togetherai, openrouter, xai, deepseek, vercel ai
gateway, fireworks-ai), none of which implement `/v1/responses` at all, so they stay on
Chat Completions unconditionally. Routing by host rather than by model-id
substrings such as "-pro" or "deep-research" keeps Perplexity's
`sonar-pro`/`sonar-reasoning-pro`/`sonar-deep-research` models off an
endpoint their server does not have.

**`providers/azure.rs`: still a model-based allowlist** —
`providers/responses.rs`'s `requires_responses_api(&ChatRequest)`. Azure has
no third-party-vendor-sharing concern (every request through this dedicated
adapter is already known to be Azure OpenAI), but its regional/api-version
rollout of Responses support lags direct OpenAI, so blanket-forcing it risks
breaking a currently-working deployment that hasn't caught up yet. Two
independent triggers:

| Trigger                                                                                                | Models covered                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Responses-only outright (no Chat Completions endpoint at all)                                          | codex family (`gpt-5-codex` … `gpt-5.3-codex`, future point releases), `computer-use-preview`, `-pro` siblings (`o1-pro`/`o3-pro`/`gpt-5-pro`), deep-research (`o3-deep-research`/`o4-mini-deep-research`)                                                                                                                                                                                                                                                              |
| GPT-5.4+ chat family (`gpt-5.4`, `gpt-5.5`, `gpt-5.6`, …) **and** the request carries tool definitions | these models reason by default even when `reasoning_effort` is never sent, and OpenAI 400s that combination unconditionally on Chat Completions: _"Function tools with reasoning_effort are not supported for `<model>` in `/v1/chat/completions`. To use function tools, use `/v1/responses` or set `reasoning_effort` to `'none'`."_ Forcing `'none'` would silently disable reasoning the moment any tool is available, so Responses is the fix, not the workaround. |

The second trigger covers dual-support models such as `gpt-5.6-luna`, which
are not on the Responses-only list but return 400 on every tool-carrying
turn over Chat Completions. It's scoped by parsing the
point-release number after `gpt-5.` (`>= 4`) rather than an exact string
list, so a future `gpt-5.7` etc. is covered without a code change.

The model options (`llm_config.model_options`, applied only by the Enterprise
gateway, see the [Ellmgate documentation](https://docs.ellmgate.ai)) hold no override of
the Responses/Chat Completions choice.

### Provider rate limits: automatic, bounded, safe retry

A real OpenAI 429/`rate_limit_exceeded` can still happen even after routing
to Responses correctly — a burst of rapid turns (an agentic tool loop firing
many completions in quick succession) can exceed a per-minute limit on its
own. OpenAI can deliver this **mid-stream**, after the
HTTP connection already succeeded (`response.created`/`response.in_progress`
fired) but before the first real content — a Responses-API SSE `error`
event with `code: "rate_limit_exceeded"`.

`routes/chat/streaming.rs` retries transparently in both places this
failure can surface, up to `MAX_RATE_LIMIT_RETRIES` (2) extra attempts,
following [OpenAI's own documented rate-limit guidance](https://developers.openai.com/api/docs/guides/rate-limits)
as closely as each failure point's available information allows:

- **Upfront** — `chat_stream()` itself returns `Err(RateLimited(retry_after))`
  before any stream exists (`open_chat_stream_with_retry`, used by both
  `start_stream` and `start_step_stream`). Always safe: nothing has happened
  yet. Every provider adapter reads a refused upstream reply through
  `UpstreamRejection::read` (`providers/upstream_error.rs`), which parses the
  standard `Retry-After` header with `retry_after::from_headers`
  (`src/retry_after.rs`: delta-seconds or an HTTP date, capped at one hour,
  `MAX_RETRY_AFTER`) before the body is consumed and carries it on
  `ProviderError::RateLimited`. The cap applies to every adapter, not only
  OpenAI and Azure — OpenAI's guidance verbatim: _"follow Retry-After when
  the header is present and contains a valid value."_
- **Mid-stream** — the stream opened fine but its first real event is the
  rate-limit error (`stream_and_persist`'s `Err(e)` branch, via
  `safe_to_retry_rate_limit` + `reopen_upstream_for_retry`). Gated on **zero**
  output so far, checked on both the model-side accumulators
  (`assistant_buf`/`tool_calls_buf`) and the client-delivery flags
  (`content_sse_emitted`/`openai_tool_deltas_sent`) — a retry must never
  duplicate content the user already saw or re-run a tool call that may
  already have executed (a write/delete tool run twice would be a real
  correctness bug, not just a UX blemish). No `Retry-After` equivalent is
  available at this point (the initial response was already a 200 OK before
  the upstream SSE error event arrived), so this path always falls through to the
  schedule below.

`effective_rate_limit_backoff()` is the single place both paths route
through: use the parsed `Retry-After` when present (capped at
`MAX_RATE_LIMIT_BACKOFF`, 30s, so a slow or misbehaving upstream can't stall
one interactive turn for minutes just because it said so); otherwise fall
back to a jittered exponential schedule (`rate_limit_retry_backoff`) — base
8s doubling to 16s (a long-running session with a large accumulated context
can exceed a tokens-per-minute budget within two or three requests, and TPM
budgets reset on a rolling 60-second window), plus up to +25% randomised
jitter (`apply_jitter`, mirroring OpenAI's own formula
`delay *= exponential_base * (1 + jitter * random())`) so that concurrent
sessions sharing the same tenant credential — and therefore the same
underlying rate limit — don't all retry in lockstep at the exact same fixed
intervals.

`providers/responses.rs`'s SSE `"error"`/`"response.failed"` handlers
classify the mid-stream error code with `classify_mid_stream_error`, so the
retry logic can tell a transient rate limit apart from any other failure.
Only `rate_limit_exceeded` is classified as retryable; other codes keep the
generic (non-retried) behaviour deliberately — an unverified code
should fail loud, not silently retry something that retrying can't fix.

Not retried: anything past the first output, and non-rate-limit errors
(bad request, auth failure, etc.) — retrying those would just repeat a
non-transient failure. Per OpenAI's own caveat, _"unsuccessful requests
contribute to your per-minute limit, so continuously resending a request
won't work"_ — which is exactly why retries are capped rather than
unbounded, and why the backoff is sized against the real 60-second TPM
window rather than kept short.

The `x-ratelimit-reset-tokens`/`x-ratelimit-reset-requests`
(OpenAI-specific headers using a Go-style duration string like `6m0s`,
rather than `Retry-After`'s plain integer seconds) aren't parsed — `Retry-After`
is what OpenAI's own guidance frames as the primary signal to check, and
covers the confirmed failure shape adequately on its own.

### Reading provider streams

Every provider that streams over SSE (OpenAI, Azure, Anthropic, Google, Vertex and Cohere) opens its upstream reply with `upstream_events` (`src/providers/upstream_sse.rs`). It refuses
a reply that is not `text/event-stream` before reading it (a stream parse error), then reads the body
with the shared Rust parser (`packages/sse-rs`), so CR, LF and CRLF line endings, comments,
multi-line `data` and an unterminated final frame (discarded) follow the WHATWG rules on every
provider. One provider event may be up to 16 MiB (`UPSTREAM_EVENT_BYTES`); a larger one ends the
stream with a parse error. A body error mid-stream maps like any other body error (`map_body_error`:
`Timeout` or `Interrupted`). Bedrock uses the AWS event stream, not SSE. Tests:
`src/providers/upstream_sse_tests.rs`.

### Provider deadlines and safe failure reporting

Without a deadline, a provider that accepts the connection and then never
answers would hold a turn open for up to the 300s HTTP client timeout,
retried twice. `providers/stream_deadline.rs` bounds every chat stream opened by `open_chat_stream_with_retry` and
`reopen_upstream_for_retry`:

| Deadline                                                              | Default | Override (seconds)                                     |
| --------------------------------------------------------------------- | ------- | ------------------------------------------------------ |
| Response headers, per attempt                                         | 90s     | `GATEWAY_PROVIDER_FIRST_RESPONSE_TIMEOUT_SECS` (5–120) |
| All header attempts together, including rate-limit waits              | 240s    | `OPEN_ATTEMPTS_BUDGET` (fixed)                         |
| Longest gap between events once streaming, including before the first | 240s    | `GATEWAY_PROVIDER_STREAM_IDLE_TIMEOUT_SECS` (5–290)    |

A model that reasons silently counts as a gap, which is why the event gap is
generous and capped just under the 300s HTTP client limit rather than tight.
A missed header deadline is `ProviderError::Timeout`, retried at most once
(`MAX_TIMEOUT_RETRIES`). A missed event gap is never retried, because the
whole window has already been spent. Either is then reported as
`GatewayError::ProviderTimeout`: HTTP 504, code `provider_timeout`
in the body and `x-ellmgate-error-code`, or a mid-stream native `turn.failed` frame
carrying the same code (`provider_failure_payload`). The wording is fixed;
upstream detail stays in the server log only. `provider_unavailable` (502) now
carries its code the same way. A provider whose own configuration is unusable
(a base URL that is missing, malformed, not HTTPS or outside the adapter's
permitted hosts, an empty or malformed Bedrock or Vertex credential, a missing
or invalid Bedrock region, an adapter not in this build) is
`ProviderError::NotConfigured`, answered as `503 provider_not_configured` with
the fixed text "The model provider is not available. Contact your
administrator.", `Cache-Control: no-store`, `Retry-After` and the code in
`x-ellmgate-error-code`, never as a `400` with the reason in `details.issues`.
The reason is logged as the `reason` field with `request_id`, `provider` and
`model` (`chat: provider is not configured`), and failover treats it as
`provider_unavailable`. On the native wire, the gateway sends a
`turn.provider.retried` SSE event before and after each mid-stream retry so client
deadlines (which ignore keep-alive comments) do not fire during a retry.

Sign-in failures are split the same way (`auth.rs::rejection_for_decode_error`):

| Code (401)        | When                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `token_expired`   | A genuine token, correctly signed, past its expiry                                                                                        |
| `token_untrusted` | Signing key not in the IdP's JWKS after a refresh, bad signature, wrong issuer or audience (checked even when the token has also expired) |
| _(none)_          | Missing or malformed header or token, an unknown key while JWKS refreshes are rate-limited, and every other failure                       |

The signature is checked before expiry, so a forged token can never be
reported as merely expired. The native body is the house envelope with the
code (`{"error":{"code":"token_expired","message":"unauthenticated","status":401}}`), and a missing or
malformed token answers code `unauthorized`. Clients turn these codes into plain-language messages — see
[provider deadlines and failure reporting](https://docs.ellmgate.ai).

## Managed agent tools (WebUI / gateway chat)

When a chat client omits an explicit `tools` array, the gateway builds an **agentic tool registry** from the admin console internal catalog and runs a multi-step tool loop.

### Tool injection flow

```mermaid
sequenceDiagram
    participant Client as WebUI / integration client
    participant GW as Gateway
    participant AC as Admin Console

    Client->>GW: POST /v1/chat/completions (optional tools[], tool_preferences{})
    GW->>AC: fetch_agent_tools (persona + license context)
    AC-->>GW: websearch, webfetch, task
    GW->>GW: apply_tool_preferences (filter managed tools)
    GW->>GW: agentic loop — call_tool → LLM until done
    GW->>GW: persist chat_message_tool_events per managed tool call
    GW->>GW: write work session snapshots + outbox events (v1 capture path)
    GW-->>Client: SSE or JSON completion
```

| Managed tool | When included                                                                           |
| ------------ | --------------------------------------------------------------------------------------- |
| `websearch`  | Web search policy enabled + persona permits; executed in the gateway (see Web service)  |
| `webfetch`   | Persona permits; executed in the gateway (see Web service)                              |
| `task`       | Primary-facing persona permits `task` and at least one enabled sub-agent persona exists |

"Permits" means the caller's policies do not deny the tool on every call, no organisation control refuses it, and the persona does not deny it on every call. With the tools the gateway loads the caller's Tool Access policy (`AdminClient::fetch_tool_policy`, `GET /internal/v1/gateway/users/{userId}/tool-policy`: ordered rules with `position`, `ruleId` and `onBlock`, the controls that apply in every app and the on-block settings) and checks every call, managed, MCP and plugin alike, against it before the persona's rules (`CallerToolPolicy::decide` in `src/tool_policy.rs`, `gate_call` in `src/tool_policy_gate.rs`): controls first as the floor, then the top matching custom rule, then the default for the tool kind (`policy-tool-defaults.json`). A deny refuses the call with the class sentence ("Network access is blocked by your organisation, ...", never the rule), is audited as `gateway.tool_approval.policy_denied` with its refusal class and follows the on-block setting (`src/policy_block.rs`: `end_turn` finishes the turn as `policy_blocked` with `refusalClass`, `continue` goes on until the per-turn limit ends it as `policy_block_limit`). In both modes the per-session limit (counted in Redis) ends the turn as `policy_block_limit`, records `gateway.tool_approval.repeated_block` and, for a signed-in person on the native wire, holds the session (`src/policy_hold.rs`, columns from migration `1013_chat_session_policy_hold.sql`, `policyHold` on `turn.finished` and `SessionSummary`): turns, retries and edits answer `409 policy_hold` until `POST /api/v1/sessions/{sessionId}/policy-hold/acknowledgement` (`src/routes/session_policy_hold.rs`, owner only, `204`, audited as `gateway.tool_approval.policy_hold_acknowledged`) clears it; only clearing a `session_limit` hold resets the count, so acknowledging a session without one keeps it. If Redis cannot count, the per-turn limit still applies, `gateway_policy_block_count_unavailable_total` counts each failure and at most once every five minutes per process the security event `security.policy_block_count_unavailable` is logged at error level and the audit event `gateway.tool_approval.block_count_unavailable` is recorded for the person and session (no tool, server or class). `ask` offers a session approval scoped to the exact call and the deciding rule; `ask_every_time` never does. When the policy or the managed tools cannot be loaded, the turn runs without gateway tools and the reply carries `x-ellmgate-tools-unavailable: 1`. The gateway never runs this loop for an engine client (TUI, Desktop, VS Code), even when its turn omits `tools`. The direct routes (`/api/v1/web-searches`, `/api/v1/web-fetches`, declarative plugin calls, MCP tool calls) apply the same check (`authorise_direct_call`): a deny answers `403 policy_blocked`, an ask is accepted only from a caller that asks the person itself (`caller_asks_itself`: an engine client, or a delegated bot host token, which the bot route scope admits only on the MCP inventory and call routes) and refused with `403 approval_required` otherwise. The declarative plugin call route refuses integration keys and service callers with `403 tool_not_allowed`, audited as `gateway.tool_approval.unavailable` (`refuse_unattended_caller`, `src/routes/declarative_plugins.rs`), because it does not apply the MCP route's per-operation rate limit, delegation scope, argument DLP or the key's tool allowlist. A `webfetch` URL rule (a tool rule, a `capability:network_outbound` rule or a persona rule) is matched against the canonical URL with the shared matcher `ellmgate_engine_config::url_rule::url_rule_matches` (lower-case scheme and host, IDNA, no default port, credentials, fragment or trailing host dot; the pattern's scheme, host and port against the URL's own, host wildcards never crossing `/ ? # @ :`, the path against the path and query; a deny also covers every port, both web schemes, the decoded path and the plain-text match), the same function and vectors as the console's `PolicyUrlRule` (`packages/platform-core/src/schemas/policy-url-rule.vectors.json`). Both web fetch paths decide on the parsed URL they fetch (`PreparedWebCall`, `post_fetch`) and decide again on every redirect hop (`PolicyHops`, `src/tool_policy_gate.rs`, through `HopGuard` in `src/web/fetch.rs`): a denied hop stops the fetch with the policy refusal and is audited, and a hop asked about by a rule other than the one that decided the first request is refused with `approval_required`. Web search pages fetched for result content pass the same decision for the page and each redirect hop (`ContentFetchGuard`): only allowed pages are fetched, a refused page keeps its result entry without content, and a denial is audited once per request or turn. A persona rule is applied per call by the gateway as for MCP tools (`PersonaApproval::authorise_with`, `src/agent_tools_persona.rs`): a persona deny refuses the call, a persona ask asks the person on the WebUI and refuses the turn with `403 approval_required` where nobody can be asked, and a pattern matches the URL for `webfetch`, the query for `websearch` and the sub-agent for `task`. A policy ask and a persona ask on the same call make one prompt, and a remembered session approval is scoped to both rule sets (`approval_fingerprint`, `src/agent_tools.rs`). The console builds the caller's rules with the same resolver as the signed agent config (`resolveCallerPolicy`, `packages/admin-console/src/lib/server/caller-tool-policy.ts`); see the admin guide [Policies](https://docs.ellmgate.ai) for precedence.

### Persona on every chat turn

Every chat turn has a persona. `assemble_system_context` (`src/routes/chat/system_context.rs`) looks it up by `persona_id`, else by a non-blank `persona_name`, else asks the console for the tenant default with `AdminClient::default_persona` (`GET /internal/v1/gateway/default-persona?app=…`, `src/admin/admin_client_1.rs`). The app is `PersonaApp::for_caller` (`crates/core/src/admin/identity.rs`): `bots` for a bot delegation, the allowlisted component of `x-ellmgate-client` otherwise, and `organisation` for integration keys and compatible routes. A disabled or hidden persona, or a console with no usable primary persona (404), refuses the turn with 403 `persona not available`. Web chat and integration turns get the persona's system prompt; TUI, Desktop, VS Code and bot host turns do not, because the engine already sent its agent's prompt. The resolved name (`SystemContext.persona_label`, a `String`) labels MCP access, managed tool calls and the request log. The MCP routes (`/api/v1/mcp-inventory`, `/api/v1/mcp-servers/{serverName}/tool-calls`, `src/routes/mcp.rs`) resolve the persona the same way: a non-blank `persona` is used as given, otherwise `persona_name_for_caller` (`src/routes/chat/system_context.rs`) asks `AdminClient::default_persona` for the caller's app and refuses a disabled or hidden default with 403 `persona not available`. `AdminClient::fetch_mcp_access`, `fetch_agent_tools`, `call_agent_tool` and `resolve_agent_task_plan` take the persona name as `&str`, so the console always gets `personaName` in the query or the body. Tests: `src/routes/chat/system_context_tests.rs`, `src/routes/mcp/tests/persona.rs`, `src/admin.rs` (`agent_tool_payload_tests`).

### MCP tool approvals (persona `ask` rules)

A persona permission rule that sets an MCP tool to `ask` or `ask_allow_session` pauses a gateway-run MCP call before the MCP server is reached. A person on the native turn stream (the WebUI) is asked with `turn.approval.requested` and answers through `POST /api/v1/sessions/{sessionId}/approvals/{approvalId}/decision`; every other caller (integration keys, bot delegated tokens, service and console assistant callers, a user token on the OpenAI or Responses wire) is refused with `403 approval_required`. Pending approvals and session approvals are kept in Redis so any replica can take the answer. `GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS` (default 120, held between 5 and 300) is how long an unanswered approval waits before it counts as a deny. Code: `src/tool_approval.rs`, `src/tool_approval/`, `src/routes/tool_approvals.rs`, `src/routes/chat/tool_approvals.rs`, `AgentToolRegistry::ask_person` in `src/agent_tools.rs`. Design and the full rules: [MCP governance: persona permission rules](https://docs.ellmgate.ai).

### Persona model strategy (WebUI and integration turns)

For WebUI turns and integration key turns the gateway chooses the turn's model from the persona, as the engine does for TUI, Desktop and VS Code (`src/routes/chat/persona_model.rs`). The console sends each persona's `modelStrategy`, `model` and `routingRules` on the persona routes (`GatewayCatalogueApi.Persona`, `packages/platform-core/src/internal-api/gateway-catalogue.ts`; `toGatewayPersona`, `packages/admin-console/src/lib/server/gateway-personas.ts`), and `prepare_start_stream_params` resolves the persona once, before the model check, and passes it on to `assemble_system_context_for`.

| Strategy                         | Model the turn uses                                                                                                                                                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit`, `user_choice`         | The model the client names (`model`, `providerId`), as before                                                                                                                                                                                     |
| `fixed` with a `model`           | The persona's model. The client's model is ignored. If the caller may not use the persona's model the turn is refused with 400 `model_not_available`; it never falls back to the client's model                                                   |
| `fixed` without a usable `model` | The model the client names                                                                                                                                                                                                                        |
| `routed`                         | The first of these the caller may use: the model of the first matching rule, the persona's `model`, then the organisation default. The client's model is ignored. With no model allowed at all the turn is refused with 400 `model_not_available` |

- Rules are evaluated by the shared evaluator in `ellmgate-engine-config` (`packages/engine-config-rs/src/routing.rs`, built here without `preserve-order`), on the last user message as the client sent it (a retry reads the stored user message, an edit the edited text), always as a primary run. A stored rule that cannot be read is skipped and never matches.
- "The caller may use" is the caller's allowed models from `GET /internal/v1/gateway/users/{user}/models` (`AdminClient::allowed_models`), which for an integration key is already narrowed to the key's allowed models. A persona can never widen what a key or a role allows.
- The organisation default is the first provider default model in the caller's chat catalogue (`AdminClient::chat_providers`, read only when the rule and persona models are not allowed) that the caller may use, else the first allowed model by provider and model id.
- The chosen model is the one in the response's `model` field, the stored assistant message, usage and the request log. A refused turn records the persona's model (for a routed persona, its first candidate) in the request log and the denial audit, and stops before the session is provisioned.
- TUI, Desktop and VS Code turns and bot host turns keep the model their engine chose, because the engine already applied the persona. An engine client claim (`x-ellmgate-client` of `tui`, `desktop` or `vscode`) counts only when the request also carries a device assertion that verifies for an enrolled device (`DeviceStanding::EnrolledDevice`, settled in `src/client_claim.rs` by the gate in `src/routes/mod.rs`); any other caller that declares one is treated as `webui`, so a WebUI user or an integration key always gets the persona's model, whatever client it declares. A disabled or hidden persona chooses nothing; the turn is refused later with 403 `persona not available`.
- The log event is `persona_model_selected` with the strategy and the source (`persona_fixed`, `rule`, `persona_default` or `organisation_default`); `routed_model_unavailable` is logged for each fallback. Model ids are not logged.

Tests: `src/routes/chat/persona_model_tests.rs` (strategies, fallbacks and every case in `packages/engine-config-rs/fixtures/persona-routing.parity.json` through the gateway's persona wire format and selection), `src/routes/chat/persona_model_gate_tests.rs` (refusals, integration keys, engine clients), `src/client_claim_tests.rs` (an engine claim needs an enrolled device). Conformance: `community.gateway.fixed-persona-model`, `community.gateway.routed-persona-model` and `community.gateway.engine-client-header-needs-enrolled-device` (`packages/control-conformance/cases/gateway/`).

The gateway does not apply the role effort policy: it forwards the `reasoning_effort` a client sends. The engine fills it in for TUI, Desktop, VS Code and bot turns (see the admin guide [Roles](https://docs.ellmgate.ai)).

### Sub-agent `task` model call

The gateway runs the sub-agent's model call itself; the admin console never calls a model provider for it. `AgentToolRegistry::call_task_tool_streaming` (`src/agent_tools.rs`) checks the key allowlist, the offer, the organisation policy and the persona as for any managed tool, then the turn's task budget (`TaskCallBudget`: at most `MAX_PARALLEL_TASKS` = 4 tasks at once and `MAX_TASKS_PER_TURN` = 16 per turn) and the caller's request rate limit (`RateLimiter::check_request`), then calls `run_task` (`src/subagent_model.rs`) with the turn's `SubagentModelScope`, which `prepare_start_stream_params` (`src/routes/chat/prepare.rs`) attaches to the registry with the turn's tuned providers, content scanner, selected model, session, request log surface, caller and output bound. `run_task`:

1. Fails closed when the registry has no scope, with `SUBAGENT_UNAVAILABLE_MESSAGE`; there is no other path.
2. Asks the console to resolve the task (`AdminClient::resolve_agent_task_plan`, `POST /internal/v1/gateway/users/{user}/agent-tools/task-resolutions`, contract `gateway.users.agentTools.taskResolution`, body `AgentTaskResolutionRequest` with the arguments, persona and the turn's provider and model). The console applies the offer, policy and delegation checks and answers `AgentTaskPlan`: the sub-agent type, its system prompt and the task text.
3. Checks the caller's model access (`entitled_model_or_refuse`), DLP-scans the task text on the `chat_prompt` surface and plants the canary, then applies the content filter and quota (`evaluate_turn_policy_audited`, which records the denial audit and request log).
4. Sends a tool-less `ChatRequest` (system prompt and task text, `max_tokens` from the turn or `SUBAGENT_MAX_TOKENS`) through the gateway's provider client under a budget reservation and a provisional usage record (`reserve_auxiliary_usage`, `bounded_auxiliary_call`), relaying each delta to the caller's channel, where `forward_subagent_deltas` (`src/routes/chat/streaming/subagent_egress.rs`) screens it with the reply DLP before the WebUI gets `subagent.text.appended`.
5. Settles usage into the ledger (`record_reserved_auxiliary_usage`) and records one request log row on the turn's surface with its own request id (`subagent_task_failed` when the stream fails). The streamed text and the provider's usage are kept in a `StreamTally` owned outside the timed call, so a call cut off at the auxiliary limit is billed for the reported usage, or an estimate from the streamed text, not for nothing.

A provider failure returns `SUBAGENT_FAILED_MESSAGE`, never the provider's text; an empty reply returns `SUBAGENT_EMPTY_MESSAGE`. The agentic loop then DLP-scans the result as a tool result before it reaches the model. Tests: `src/subagent_model_tests.rs`.

A refused tool call or task resolution is read once by `agent_tool_rejection` (`src/admin/http_support.rs`): the code comes from `x-ellmgate-error-code`, or from the house `ErrorResponse` body when the header is absent, and only the route, status and code are logged. A 5xx reply or a body that is not the house envelope is `GatewayError::AdminConsoleUnavailable`. A 4xx code maps to fixed text the model receives: `not_found` to `AGENT_TOOL_NOT_FOUND_MESSAGE`, `forbidden` to `AGENT_TOOL_FORBIDDEN_MESSAGE`, `invalid_request` to `AGENT_TOOL_INVALID_MESSAGE` and any other code to `AGENT_TOOL_REFUSED_MESSAGE`. The console's message and body never reach the log or the model. A non-2xx body is read through `read_body_capped` with `MAX_AGENT_TOOL_ERROR_BODY_BYTES` (64 KiB). Tests: `src/admin_agent_tool_rejection_tests.rs`.

### `tool_preferences` (WebUI composer)

WebUI sends `tool_preferences: Record<string, boolean>` on chat requests. Keys use composer names (`web_search`); the gateway maps `web_search` → `websearch` when filtering.

```typescript
{
  tool_preferences: {
    web_search: true,
  },
}
```

Omitted keys default to enabled for managed tools returned by the admin console. Explicit `false` removes the tool from the registry before the agentic loop starts.

### Client diagnostic events (`POST /api/v1/client-events`)

The WebUI reports failures that happen only in the browser (a sign-in that failed client-side validation or never reached the console, a gateway the browser could not reach, a provider refusal it showed, an error boundary, a bootstrap failure, a failed fetch), so they appear in the gateway log beside the server-side records they relate to. Route `src/routes/client_events.rs`, validation and logging `src/client_events.rs`, contract `ellmgate_gateway_api::client_events`.

- **Access.** Mounted with the other native routes behind `enforce_enterprise` (bearer, active user and licence checks, device proof, the general per-user request budget) and taken through the `AuthedUser` extractor, so only a signed-in user can report. Anonymous callers, integration keys and service tokens answer 401; delegated bot tokens answer 403 `bot_scope_denied` (the route is outside the bot scope). The path is on the browser route allow-list for exempt WebUI tokens (`src/device_assertion/exempt_scope.rs`).
- **Body.** `{"events": [...]}`, 1 to 20 events, at most 8 KiB. The cap is a route-level `DefaultBodyLimit`, so a larger body answers 413 `payload_too_large` before it is read, and the parser checks the length again. Unknown fields are refused at both levels (`deny_unknown_fields`). Each event has `code` (closed: `sign_in_failed_client`, `gateway_unreachable`, `provider_refused`, `boundary_error`, `bootstrap_failed`, `fetch_failed`), `route` (a route template from a server-side allow-list, never a raw path; see Route allow-list below), optional `requestId` (a UUID, the gateway request id the browser saw), optional `errorCode` (`^[a-z_]{1,64}$`), `clientVersion` (`^[A-Za-z0-9.+-]{1,64}$`) and `occurredAt` (RFC 3339, at most 24 hours old and 5 minutes ahead). There is no free-text field: no message, stack trace, URL, email, prompt, file name or token can be sent. A refusal answers 400 `invalid_request` with the field in `details.issues`.
- **Route allow-list.** The contract fixes the shape of `route` (`ClientEventRoute` in `ellmgate_gateway_api::client_events`): `other`, `/`, or lowercase literal segments (`[a-z]+` joined by single hyphens) and `:param` segments, at most 64 characters (`CLIENT_EVENT_ROUTE_PATTERN`, checked by `is_route_template`). A query string, a digit, an id, an uppercase letter, an empty segment or a URL never fits that shape. The gateway then accepts only the templates the running edition allows (`route_allowed` in `src/client_events.rs`): `other`, the Community routes `COMMUNITY_CLIENT_EVENT_ROUTES` (`/`, `/login`, `/auth/callback`, `/shared/:id`) and the routes the installed edition registers in `Extensions::client_event_routes` (`src/extensions.rs`; `extensions::community()` registers none). The Enterprise gateway registers the WebUI Wiki routes `/wiki` and `/wiki/:pageSlug` (`WIKI_CLIENT_EVENT_ROUTES` in `gateway-enterprise`). A batch holding any route outside the allow-list is refused before any other check with the same 400 `invalid_request` as a body that does not match the schema, so the Community gateway answers a Wiki route exactly as it answers any other unknown value. The wire value is unchanged: a client that sent one of the earlier enum strings sends the same string.
- **Budget.** 12 requests and 60 events per user per minute (Redis, through `RateLimiter::check_web_operation` and `check_web_units`, failing closed like the other budgets). Over the budget the route answers the standard 429 `rate_limited` with `Retry-After`.
- **Reply.** 202 `{"data": {"accepted": n}}`.
- **Log record.** Each accepted event is one `WARN` record under the tracing target `ellmgate_gateway::client_events` with `event = "client_event"`, `tenant` and `user` (internal UUIDs, as the gateway logs them elsewhere; never an email), `code`, `route`, `request_id`, `error_code`, `client_version` and `occurred_at`. The gateway logs JSON only (`src/server.rs`), and every field is a closed value or matches a pattern without control characters, so a client cannot inject a log line (OWASP ASVS 5.0 V16.4.1). Find a user's browser failures by filtering on the target and joining `request_id` to the gateway's request records.
- Tests: `src/client_events_tests.rs` (schema refusals, the Community route allow-list and an edition's registered routes, the clock window, the JSON record), `src/extensions_tests.rs` (the Community edition registers no route), `gateway-enterprise` `tests/client_event_routes.rs` (the Enterprise edition accepts the Wiki routes and still refuses a raw path or an unregistered template), `tests/client_events_route_proof.rs` (401 for anonymous and integration callers, 202, 400, 413 and 429 through the router; needs `GATEWAY_TEST_REDIS_URL`), `src/server_cors_tests.rs` (the WebUI preflight passes).

### Web service (`/api/v1/web-searches`, `/api/v1/web-fetches`, `/api/v1/web-access-events`)

The gateway is the only component that reaches the internet for AI web search and fetch. Engines, the WebUI tool loop, and other clients call these endpoints; the WebUI loop runs `websearch` and `webfetch` in process through the same service (`src/web/`), so every client gets identical policy, SSRF, and rendering behaviour.

| Endpoint                         | Body (camelCase, unknown fields rejected)                                                                                               | Per-user budget                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `POST /api/v1/web-searches`      | `query` (1 to 500 chars), `numResults` 1 to 20, `category`, `timeRange`, `language`, `page` 1 to 5, `includeContent`                    | 30 / min                                       |
| `POST /api/v1/web-fetches`       | `url` (http or https), `format` (`markdown`, `text`, `html`), `timeout` 1 to 120 seconds, `maxChars` 1,000 to 200,000 (default 100,000) | 60 / min                                       |
| `POST /api/v1/web-access-events` | `events` 1 to 20 of `{kind: "shell_egress", outcome: "blocked" or "would_block", host}`; answers 202 `{accepted}`                       | 60 / min per user, 600 events / min per tenant |

- Blocked categories come from the Ellmgate web category pack (`packages/web-categories/pack`), a hashed, versioned file compiled into the gateway binary (`include_bytes!` in `src/web/category_pack.rs`) and checked against its manifest sha256 at startup. `GATEWAY_WEB_CATEGORY_PACK_DIR` is an optional override that loads a newer pack from a folder instead; an override that is missing or fails its check fails closed rather than falling back. Decisions use the shared `ellmgate-web-category-pack` crate in this order: allow list, custom blocked domains, business safety net (skips bundled categories only), bundled categories, Enterprise threat-feed pack, then allowlist mode. If the pack is missing or corrupt, requests for policies that block categories answer 503 instead of passing unfiltered. An Enterprise tenant's threat-feed pack is fetched by hash from the admin console, verified and cached in memory; if it cannot be fetched, that tenant's web requests answer 503. When `adult` is blocked and the policy is enforced, SearXNG is asked for `safesearch=2`.
- Search always queries the bundled SearXNG index at `GATEWAY_WEB_SEARCH_URL`, which the deployment operator runs; no policy field chooses another index, and `searchBackend` or `searxngUrl` sent by an older admin console is ignored. With the variable unset, search answers 503 `web_search_unavailable`. Raw index results are cached in Redis for 600 seconds per tenant and normalised query; the web access policy is applied after the cache read, so a policy change takes effect within about 30 seconds (the policy cache lifetime).
- `GATEWAY_WEB_SEARCH_REQUIRE_TLS=true` requires a configured HTTPS search URL. Outside explicit development, any configured search URL and all search requests require HTTPS regardless of this setting. Set `GATEWAY_WEB_SEARCH_CA_FILE` to require HTTPS and make the supplied private PEM CA bundle the search client's only trust source. Search and health probes verify the certificate chain and hostname with redirects disabled. The [search TLS Compose overlay](../../docker-compose.caddy-search-tls.yml) serves HTTPS directly from SearXNG's Granian listener.
- The tenant web access policy comes from `GET /internal/v1/gateway/web-access-policy`, cached for 30 seconds per tenant. If it cannot be loaded the endpoints fail closed with 503, and the failure (including a threat feed pack that cannot be fetched) is remembered for 10 seconds so a broken console or missing pack is not asked again on every request.
- Fetches refuse private, loopback, link-local, and reserved addresses, pin the resolved address for the connection, follow at most 5 redirects by hand, and re-check the address, the web access policy and the caller's Tool Access policy (`HopGuard`) on every hop. Bodies are streamed with a 5 MB cap. Every fetch identifies itself as `User-Agent: Ellmgate-Gateway/<version>` (`gateway_identity::USER_AGENT`, also sent on the gateway's calls to the admin console) and never as a browser.
- Errors use the house envelope `{"error": {"code", "message", "status", "details"?}}`; the code is also in the `x-ellmgate-error-code` header (`web_access_denied`, `web_search_unavailable`, `web_private_address`, `web_fetch_failed`, `invalid_request`, `web_rate_limited`, `web_internal_error`). Each code has fixed text; the host, a closed `reason` and any limit are in `details`, and `invalid_request` lists `details.issues` (`src/web/error.rs`). A 429 carries `Retry-After`.
- Policy `enforcement: "observe"` turns every domain policy block (search filtering, each fetch redirect hop, MCP and declarative URL arguments) into a recorded `would_block`; private address refusals, DLP and rate limits stay enforced (`src/web/policy.rs`, `src/web/governance.rs`).
- MCP and declarative tool calls (`/api/v1/mcp-servers/{serverName}/tool-calls`, `/api/v1/declarative-plugins/{pluginName}/calls`, the WebUI tool loop) are refused with 403 `web_access_denied`, with the host and the closed `reason` in `details`, when any http, https, ws, wss or ftp URL in their JSON arguments names a blocked host. Arguments nested more than 64 levels, carrying more than 256 URLs, or holding a URL whose host cannot be read are refused too; bare hostnames without a scheme are not detected (`src/web/tool_args.rs`).
- HTML and PDF extraction runs in a short-lived worker process (the gateway's own executable, empty environment, CPU and memory limits), at most 4 at once, abandoned after 10 seconds; pages nested more than 256 levels deep are read as plain text (`src/web/worker.rs`, `src/web/extract.rs`).
- Search, fetch, MCP denials and client-reported shell egress become web access events, queued in memory (10,000 max, flushed every 2 s or at 100) and posted best effort to `/internal/v1/gateway/web-access-events` (`src/web/events.rs`). Events name hostnames only; search terms are included only when the policy sets `recordSearchTerms`.
- `GET /internal/v1/console/web-search/health` (header `Authorization: Bearer` with `CONSOLE_TO_GATEWAY_TOKEN`; no query parameters, the deployment tenant is implied) reports the index status from a live `{index}/config` probe plus engines that failed real searches in the last 30 minutes, shared across replicas in Redis. It never runs a search (`src/web/health.rs`).
- The Community Edition build, which has no content scanner, refuses search queries and fetch URLs that contain a credential or secret using the open secrets-only detector in `packages/platform-log-rs`.
- Route tests: `tests/web_routes_proof.rs` and `tests/web_events_route_proof.rs` drive the real router (auth, enterprise gate, rate limits, strict bodies, events, health) and need only Redis: `GATEWAY_TEST_REDIS_URL=redis://127.0.0.1:6379/15 cargo test --test web_routes_proof --test web_events_route_proof -- --include-ignored --test-threads=1`. Run them one at a time: the audit event queue is process-wide and its worker lives on the first test's runtime, so parallel tests can lose each other's events. A gateway process has one runtime, so production is not affected.

See [the Ellmgate documentation](https://docs.ellmgate.ai).

### Language & Style policy

The gateway applies the tenant's Language & Style policy (admin console page "Language & Style") to every chat turn, in both editions and with no licence gate (`src/language_policy/`).

- **Source.** `GET /internal/v1/gateway/language-policy` returns `{"data": LanguagePolicy.Managed}` (`AdminClient::language_policy`, type `LanguagePolicyManaged` in `crates/core/src/admin/managed_policies.rs`). Missing or null fields take the TypeScript `DEFAULTS` values, so an absent `enabled` means disabled. The policy is cached for 30 seconds per tenant (`src/language_policy/cache.rs`). If a refresh fails the last loaded policy for that tenant is used; if it has never loaded, the turn runs without it and a warning is logged. A failure is remembered for 5 seconds so a broken console is not asked on every request. A language policy is a style control, not a security control, so it fails open.
- **Prompt.** When the policy is enabled, `prepare_start_stream_params` (`src/routes/chat/prepare.rs`) renders it with `system_prompt_block` (`src/language_policy/render.rs`), a byte for byte port of `LanguagePolicy.toSystemPromptBlock` in `packages/platform-core/src/schemas/language-policy.ts`, and inserts it as a system message (`prepend_language_block`). Persona, skills, tool hints and wiki context are prepended later, so they come before it. The provider receives all of these as one system prompt, led by the organisation policy and closed by its reminder (`single_system_prompt` in `src/routes/chat/organisation_policy.rs`). A disabled policy adds nothing. `/api/v1/sessions/{sessionId}/turns`, `/v1/chat/completions` and `/v1/responses` all go through this function; the WebUI retry and edit routes (`src/routes/chat/handlers.rs`) add the same block to the replayed history.
- **Clean-up.** When the policy lists cleanable characters, every provider stream is wrapped by `clean_assistant_text` (`src/language_policy/stream.rs`) before `stream_and_persist` reads it: in `start_stream`, `start_step_stream` (non-streaming and agentic turns) and both mid-stream retry reopen paths. Only `ChatEvent::Delta` text passes through the cleaner, so tool call names and arguments, tool call deltas, reasoning and tool results are never changed. Because the cleaned deltas feed the native SSE `turn.text.appended` frames, the OpenAI chunks, the Responses `output_text.delta` and `done` events, the non-streaming JSON bodies and the persisted assistant message, all wire formats see the same text.
- **Clean-up rules.** `ProseCleaner` (`src/language_policy/clean.rs`) ports `createLanguagePolicyStreamCleaner` from `packages/platform-core/src/schemas/language-policy-cleanup.ts`. Only single code point entries take part. The en dash becomes `-`, the ellipsis `...`, curly double quotes `"` and curly single quotes `'`. An em dash and its surrounding spaces become `-` (no leading space at the start of a line, no trailing space at the end), and any other listed character is deleted with doubled spaces collapsed. Fenced code (three or more backticks or tildes at the start of a line, any indentation, closed by an equal or longer fence of the same character) and inline code spans are passed through unchanged. An unterminated fence runs to the end of the response; an unclosed inline span ends at the end of its line. Forbidden phrases are prompt only.
- **Latency.** The cleaner holds back only what it cannot decide yet: a run of spaces that an em dash may still collapse, and up to two backticks or tildes at the start of a line that may become a fence. Everything held is released before `Done` or when the provider stream ends.
- **Tests.** `src/language_policy/fixture_tests.rs` loads the shared fixture file `packages/platform-core/src/schemas/language-policy-fixtures.json` with `include_str!` and checks every prompt block byte for byte and every clean-up case whole, one code point at a time, split at every boundary and in its stated chunks. Run `cargo test --lib language_policy`.

See [the Ellmgate documentation](https://docs.ellmgate.ai).

### Context and sessions policy

The admin console "Context and sessions" page drives three gateway behaviours, in both editions with no licence gate. Full detail, including the rollback SQL: [the Ellmgate documentation](https://docs.ellmgate.ai).

- **Source.** `GET /internal/v1/gateway/context-policy` (`AdminClient::context_policy`, type `ContextPolicyManaged`), cached per tenant in `src/context_policy/cache.rs` (30 s TTL, 5 s failure back off, last good value). Never loaded means today's behaviour: compact at 85%, keep 4, no purge.
- **Compaction.** `maybe_auto_compact` (`src/session_compaction.rs`) honours `autoCompaction`, `compactionThresholdPercent` and `compactionModel`. The summary model is resolved only once compaction is due; the admin model is skipped when its window is too small for the content and retried once with the conversation model if it fails. The per session cooldown is claimed before the summary call, a per session in-flight claim (`src/session_compaction_in_flight.rs`) admits one manual or automatic compaction at a time per gateway, a path whose compactable part is only the previous compaction's marker and summary is not compacted again, and the stored rewrite re-checks the path under a row lock, so concurrent compactions of one session commit once. Stored history is DLP scanned before the summary call, the summary is scanned as an assistant reply, every summary call is metered (usage record and request log), and the user's quota is checked before the summary model is called, so an over quota user cannot compact manually (403 `quota_exceeded`) and automatic compaction is skipped. On a compaction the triggering turn's upstream messages are spliced to the system prefix, the summary pair and the kept tail, and native SSE clients get a `session.context.compacted` event; OpenAI format responses carry `x-ellmgate-context-compacted: true`. A native turn whose body names `"compaction": "client"` (`TurnRequest.compaction`, sent by the Rust engine, which compacts on its own side) is never compacted or spliced by the gateway; the default `gateway` leaves compaction to the gateway. The field is not a security control: it only affects the caller's own session, and DLP and secret scanning still apply.
- **Overflow.** Provider "too long" rejections become `GatewayError::ContextWindowExceeded`: HTTP 400, code `context_length_exceeded`, and the same code on mid-stream error frames in every wire format.
- **Retention.** `gatewaySessionRetentionDays` purges stale web app conversations, with their messages, attachments, shared links and tool events, at most hourly per tenant (`src/session_retention.rs`, migration `1003_chat_session_retention_purge.sql`). The purge uses a fresh policy fetch (never the cached last good value), never deletes the session of the turn that started it, and stages one `gateway.session_retention.purge` audit event (system initiator, cutoff, per user counts) per purge batch in the durable audit outbox inside that batch's transaction, keyed by a UUIDv5 of the sweep id and the batch number, so no purged chat is ever left unaudited by a crash or a full outbox (see [Durable audit outbox](#durable-audit-outbox)). A shared chat whose export the console refuses to release with a per-export 4xx (for example a disabled owner) is kept and counted and the sweep goes on; only a network error, 401, 408, 429 or 5xx stops the shared pass. A chat changed after its shared copy was released keeps the chat and drops its local share row, so it no longer shows as shared.

### Session sharing (WebUI)

WebUI chat sharing follows the same rules as Session Exports: a named audience, an expiry and a purpose, with the admin console as the only authority on who may read. The gateway keeps the content (still sealed under the owner's key); the console keeps the export record, the audience grants and the audit trail. There are no public links and the share id alone grants nothing. Both editions.

- **Create.** `POST /api/v1/sessions/{id}/shares` takes `{ grants: { users, roles, departments: [{ id, includeSubDepartments }] }, ttlDays?, purpose? }` (`purpose` is `colleague` by default, or `support` or `archive`). The gateway checks ownership under the caller's RLS scope, freezes the leaf (the active leaf, else the newest message), decrypts the title with the owner's key and registers the export with `POST /internal/v1/gateway/session-exports` (`AdminClient::register_session_export`). The console applies the policy (enabled, purposes, audience kinds, expiry limits, support roles) and returns the export id and expiry, which the gateway stores in `chat_shares`. Sharing a chat again replaces the old link and removes the old export. Responds 201 `{ shareId, exportId, purpose, expiresAt }` (`ShareInfo` in `packages/gateway-api-rs/src/share.rs`). An empty chat, an empty audience (except `support`) or an out of range `ttlDays` is 400; a disabled policy is 403 `session_exports_disabled` (`src/routes/shared.rs`).
- **View.** `GET /api/v1/shares/{shareId}` and `GET /api/v1/shares/{shareId}/messages` resolve the row under the viewer's tenant scope, refuses a revoked or expired row locally, then calls `POST /internal/v1/gateway/session-exports/{exportId}/access-checks` on every view (`AdminClient::authorize_session_export`). The console evaluates the grants at read time and audits every attempt (`session_export.gateway_authorize` or `session_export.denied`, forced logging, no titles or content). A denial, an unknown id, a foreign tenant, a revoked or expired share all return the same 404. If the console cannot be reached the view fails closed (502) and nothing is shown. Only the path from the frozen leaf to the root is read, so messages added after sharing are never visible. `GET /api/v1/shares/{shareId}` answers `SharedView`: the title, `provenance` `{ ownerDisplayName, purpose, sharedAt, expiresAt, via }` and whether the title is sealed. `GET /api/v1/shares/{shareId}/messages?cursor&limit` pages the frozen transcript newest first (default 200, maximum 500), each page in chronological order; a message carries `role`, `content`, `createdAt` and `sealedContentUnavailable`. The gateway also writes a `share_view` or `share_view_denied` structured log line with ids only.
- **Unshare.** `DELETE /api/v1/sessions/{id}/shares` calls the console `DELETE .../session-exports/{exportId}` and deletes the row. If the export is on legal hold (409) or the console is unreachable, the row is marked `revoked_at` so viewing stops at once; the unreachable case still answers 502 so the client can retry.
- **Delete.** `DELETE /api/v1/sessions/{id}` and `DELETE /api/v1/sessions` (`src/routes/session_delete.rs`) first check that the person is active and the licence is usable (`enforce_active`, `enforce_license`), as rename and archive do. Before a chat row is deleted (its messages and `chat_shares` row cascade), its share is released through the console (`release_share_for_delete` in `src/routes/shared.rs`): `Deleted` or `NotFound` removes the local share row and the delete goes on; `LegalHold` keeps the chat and its share and answers `409 legal_hold` ("This chat's shared copy is on legal hold, so the chat cannot be deleted. Archive it instead.", `SHARED_COPY_ON_LEGAL_HOLD`); an unreachable console answers `503 console_unavailable` and deletes nothing. `DELETE /api/v1/sessions` first reads the state of every share of the caller from the console (`GET /internal/v1/gateway/session-exports/{exportId}/audience`, `export_on_legal_hold` in `src/routes/shared.rs`) and refuses with `409 legal_hold` when any of them is held, before any share is released or any chat is deleted; only when none is held does it release every share and delete. An unreachable console refuses with `503 console_unavailable`, again before anything is released. Each of these reads is audited by the console as `session_export.gateway_view`. A bot may delete only an unshared chat it started (`403 bot_scope_denied` for a shared one, because bots cannot see or release shares) and may not delete every chat. Each released shared copy is audited on its own: with the durable outbox, releasing a share stages a `gateway.session.delete` record with `sessionsDeleted: 0`, `sharedCopiesRemoved: 1` and the request's scope in the same transaction that drops the gateway's `chat_shares` row (`ReleaseAudit` and `release_export_for_delete` in `src/routes/shared.rs`, `release_owned` in `src/routes/shared/store.rs`). A release whose record cannot be written keeps the share row and stops the delete. So when a delete stops after some releases (a hold placed on a later copy after the up-front check, a failed `DELETE`), every copy already released is still in the gateway audit trail, beside the console's own `session_export.gateway_delete` row. Each successful delete posts a `gateway.session.delete` audit event (`SessionDeleteAuditEvent`: request id, user id, `sessionsDeleted`, `sharedCopiesRemoved`, scope `one` or `all`, no titles) to `POST /internal/v1/gateway/session-delete-audit-events`. The event is written to the durable audit outbox in the same transaction as the `DELETE`, so a deleted chat always has its audit queued; with the outbox its `sharedCopiesRemoved` is 0, because each released copy already has its own record (without an outbox, only in tests, the single posted event carries the total); if the event cannot be written (for example a full outbox) the delete is rolled back and answers an error. The background worker delivers it (see [Durable audit outbox](#durable-audit-outbox)). Tests: `src/routes/session_delete_tests.rs`.
- **Manage access.** `GET /api/v1/sessions/{id}/shares` answers the owner's live share as `ShareAccess` `{ shareId, exportId, purpose, sharedAt, expiresAt, legalHold?, audience: [{ kind: user|role|department, id, name, email, includeSubDepartments? }] }` (`packages/gateway-api-rs/src/share.rs`), and `PATCH /api/v1/sessions/{id}/shares` with `UpdateShareRequest` `{ grants }` (strict; the whole audience, at least one entry and within the share limits, else 400) replaces the audience and answers the new `ShareAccess` (`src/routes/shared/access.rs`). Both run `enforce_active` and `enforce_license`, refuse a bot with `403 bot_scope_denied` (the bot route scope refuses them too), and find the share under the caller's RLS scope with `owner_user_id` = the caller, not revoked and not expired; anyone else, a foreign-tenant negative control, a chat with no live share or a revoked one gets 404. The gateway then calls the console as the owner with `GET` or `PATCH /internal/v1/gateway/session-exports/{exportId}/audience` (identity in `x-user-subject` and `x-user-groups`, `AdminClient::session_export_access` and `update_session_export_access`), so the console's policy, limits and owner check decide and every change is audited there (`session_export.gateway_update`). A console that reports the export revoked or expired, or refuses a change with `409 export_inactive`, retires the local row (`revoked_at`) and answers 404; a held copy answers `409 legal_hold` ("This chat's shared copy is on legal hold, so who can open it cannot be changed.", `SHARE_AUDIENCE_ON_LEGAL_HOLD`); a console validation refusal is relayed as 400 and an unreachable console fails closed (502). `expiresAt` is the earlier of the console's and the local expiry; the expiry cannot be changed. Tests: `src/routes/shared/access_tests.rs` (DB proofs marked `#[ignore]`), `src/admin/session_export_access_http_tests.rs`.
- **Shared flag.** Every `SessionSummary` (`GET /api/v1/sessions`, `GET`, `POST` and `PATCH` on one session) carries `shared: true` when the caller owns a live share of that chat (`SESSION_COLUMNS` in `src/routes/sessions.rs`: an `EXISTS` on `chat_shares` with `owner_user_id = gw_user()`, `revoked_at IS NULL` and `expires_at > now()`, under the caller's RLS scope); the field is omitted when false. A bot never sees it, because `chat_shares` is closed to bot scopes.
- **Share policy.** `GET /api/v1/share-policy` forwards the caller's own bearer token to the console's `GET /api/v1/session-export-policy` and answers `SharePolicyView` `{ sharingAllowed, downloadAllowed, policy }`. `downloadAllowed` is the console's `ownerCanDownload` setting; a policy without the field reads as not allowed (`#[serde(default)]` on `SharePolicySummary::owner_can_download` and on the console policy read in `src/admin/session_export_http.rs`), so the download fails closed. The current console always sends it (`rowToPolicy` and `DEFAULT_POLICY`). The WebUI hides **Export** when it is false. `sharingAllowed` is true when the policy is enabled and at least one allowed purpose can reach someone: `colleague` or `archive` with at least one of the user, role or department audience kinds on, or `support` with at least one support role (`SharePolicySummary::sharing_allowed`). The WebUI hides **Share** when it is false. Exempt browser clients may call it (`src/device_assertion/exempt_scope.rs`).
- **Audience picker.** `GET /api/v1/share-audience?query=` (at most 100 printable characters; any other query parameter is 400) forwards the caller's own bearer token to the console's `GET /api/v1/session-export-audience` and `GET /api/v1/session-export-policy`, and returns only the candidates plus the policy fields the dialog needs (`enabled`, `defaultTtlDays`, `maxTtlDays`, `allowedPurposes`, `audience`, `supportRoleIds`, `ownerCanDownload`).
- **Download.** `GET /api/v1/sessions/{id}/download` (`src/routes/session_download.rs`) gives the owner a Markdown copy of one chat: `SessionDownload` `{ sessionId, title, format: "markdown", mediaType: "text/markdown", exportedAt, messageCount, content, sealedContentUnavailable? }` (`packages/gateway-api-rs/src/sessions.rs`). It first spends one unit of a per-person budget of 10 downloads a minute (`limit_downloads`, `DOWNLOADS_PER_USER_PER_MINUTE`, through `RateLimiter::check_web_operation` with the operation `chat_download`, the same Redis limiter as the other per-operation budgets; over it answers `429 rate_limited`, and an unreachable Redis fails closed with 429 unless the operator opted into fail-open). It then runs `enforce_active` and `enforce_license`, refuses a bot with `403 bot_scope_denied`, then reads the session export policy fresh from the console with the caller's bearer token (`GET /api/v1/session-export-policy`) and refuses with `403 chat_download_disabled` ("Your organisation's policy does not allow downloading chats.", `CHAT_DOWNLOAD_DISABLED`) when `ownerCanDownload` is off. An unreachable console fails closed with `503 console_unavailable`. The chat is read under the caller's RLS scope, so anyone but the owner, and a foreign-tenant negative control, gets 404. Only the active branch is exported: the walk starts at the session's `active_leaf_id` (or its newest message when the pointer is empty, as the shared view does) and follows `parent_id` to the root, so earlier answers replaced by a retry and turns replaced by an edit are left out. The size is bounded before any content is read or decrypted: one query counts the branch's messages and sums their sealed content bytes (the walk stops one past the limit), and a branch over 5,000 messages (`MAX_DOWNLOAD_MESSAGES`) or 8 MiB (`MAX_DOWNLOAD_BYTES`) answers `413 chat_download_too_large` ("This chat is too large to download as one file.", `CHAT_DOWNLOAD_TOO_LARGE`); the rendered Markdown is checked against the same 8 MiB before it is sent. A refused download is logged as `chat_download_refused` (owner and session ids only) and is not audited, because nothing was served. The gateway renders the Markdown itself (`render_markdown`: the title as one heading with control characters flattened, the export time, then each message under `You`, `Assistant (model)` or `System`), posts a `gateway.session.download` audit event (`SessionDownloadAuditEvent`: request id, user id, session id, message count, format; never the title or content) to `POST /internal/v1/gateway/session-download-audit-events`, and only then answers. A failed audit post answers `503 console_unavailable` and sends nothing, so every served download is audited. Tests: `src/routes/session_download_tests.rs` (DB proofs marked `#[ignore]`).
- **Not `post_audit`.** The chat audit sink (`/internal/v1/gateway/audit-events`) records `gateway.chat.*` events and feeds chat metrics, so share views are audited by the console's authorize endpoint instead.

Migration `1004_chat_share_session_exports.sql` (core band) adds `export_id uuid NOT NULL` (unique), `leaf_message_id`, `expires_at NOT NULL` and `revoked_at` to `chat_shares`, adds an owner scoped UPDATE policy, and deletes every existing share on first apply, because old shares have no audience. The delete is a `TRUNCATE` (row level security does not apply to it) guarded on the `export_id` column being absent, so a re-run never removes new shares. The gateway has no down migrations; to roll back, run this as the migration role, then deploy the previous gateway build:

```sql
BEGIN;
TRUNCATE TABLE chat_shares;
DROP POLICY IF EXISTS chat_shares_update ON chat_shares;
DROP INDEX IF EXISTS chat_shares_export_id_key;
ALTER TABLE chat_shares
    DROP COLUMN IF EXISTS revoked_at,
    DROP COLUMN IF EXISTS expires_at,
    DROP COLUMN IF EXISTS leaf_message_id,
    DROP COLUMN IF EXISTS export_id;
DELETE FROM _sqlx_migrations WHERE version = 1004;
COMMIT;
```

The rollback truncates the table too: the previous build treats any row as a tenant wide link, so keeping rows would widen access.

### Usage metering and quota

The gateway is the only usage reporter. Every billed model call posts one row to `POST /internal/v1/gateway/users/{userId}/quota/records` (`AdminClient::record_usage`, type `UsageRecord` in `crates/core/src/admin/records.rs`).

- **Token convention.** `input_tokens` already includes `cache_read_tokens`; `output_tokens` already includes `reasoning_tokens`; `cache_write_tokens` is reported beside input and is not part of it. The total is `input_tokens + output_tokens + cache_write_tokens`; never add cache reads or reasoning again. Cost is `(input - cache_read)` at the input rate, plus `cache_read` at the cache read rate, plus `cache_write` at the cache write rate, plus `output` at the output rate. Each adapter normalises to this: OpenAI chat and Responses pass `prompt_tokens` / `input_tokens` through (cached tokens are already inside them); Anthropic and Bedrock add `cache_read_input_tokens` back to their cache exclusive input; Gemini and Vertex (`src/providers/google.rs`) report `promptTokenCount + toolUsePromptTokenCount` as input, `candidatesTokenCount + thoughtsTokenCount` as output, `thoughtsTokenCount` as reasoning and `cachedContentTokenCount` as cache read.
- **Client id and client type.** Every `quota/checks` and `quota/records` body carries `clientId` (the token's `azp` or `client_id`, or `null` for integration keys and tokens without one) and `clientType`. Every house caller sends `x-ellmgate-client: <component>/<version>; api=1; rev=N` (the engine names the client it serves, the WebUI names `webui`); the auth extractor (`src/auth_context.rs`) takes the component and keeps it only when it is `tui`, `desktop`, `vscode` or `webui` (case insensitive, `client_type_from_client_header` in `crates/core/src/auth_context.rs`) and otherwise sends `null`. The console uses `clientType` first and the `clientId` map second to label the usage source. Both are labels only: they never change limits, the Advisor or any other control. `x-ellmgate-client`, `x-request-id` and `idempotency-key` (sent by the WebUI when it creates a session) are in the CORS allowed headers (`build_cors` in `src/server.rs`) so WebUI preflights pass; there is no separate client-type header.
- **Persona name (reporting only).** A chat turn's record carries `personaName`, copied from the `personaName` the client sent with the turn (`ChatCompletionBody::persona_name`) so the console can report cost per persona for Desktop, TUI and VS Code. The gateway does nothing else with it here: no enforcement, routing or lookup. The name is trimmed and kept only when it follows the persona name rules (1 to 128 bytes, lowercase letters, digits and hyphens, starting with a letter or digit; `reportable_persona_name` in `crates/core/src/usage_persona.rs`, the same rule as `AgentHarness.AgentName` in the contract). A missing or invalid name is left out of the record and never refuses the turn or the record. It is set in `prepare.rs` (`StartStreamParams::usage_persona`), carried on the provisional entry (`ProvisionalRequest::persona_name`) and copied from it into the committed record (`commit_usage`), so the estimate, the swept entry and the real record of one attempt carry the same name; `UsageRecordBody` checks it once more before sending. OpenAI-compatible, Responses, embeddings and auxiliary records (titles, compaction, Advisor, gateway sub-agent calls) carry none. Tests: `crates/core/src/usage_persona_tests.rs`, `src/routes/chat/usage_persona_stream_tests.rs`, `src/usage_delivery_tests.rs`.
- **Idempotency key.** Each upstream attempt gets its own record and its own `Idempotency-Key` header: every `stream_and_persist` call (one per agentic step and one per failover attempt) and every auxiliary call (session title, compaction summary, Advisor) mints a fresh UUIDv7 into `UsageRecord::idempotency_key`, which is sent as the header and never in the body. `request_id` stays in the body for correlation only, so the steps of one turn share it but not the key. `src/usage_delivery.rs` reuses the record's key across its delivery retries: transport errors, 5xx, 408 and 429 are retried twice (250 ms, then 1 s); other 4xx responses are not retried. The console dedupes on the header and falls back to `request_id` only when the header is absent (older gateways).
- **Absent fields and rejections.** `session_id`, `request_id`, `duration_ms`, `reservation_id`, `agent_id` and `persona_name` are left out of the body when the gateway has no value (`skip_serializing_if` on `UsageRecord`). The console also accepts `null` for them, so an older gateway that sends `null` still delivers, and the console records `duration_ms` up to 24 hours. A rejection returns `DeliveryFailure::Rejected` with the console's reason (printable, at most 512 bytes), logged as `usage record rejected by admin-console` with `status` and `reason`. The usage outbox (`src/usage_outbox.rs`) keeps a rejected record and retries it after 6 hours (`REJECTED_RECORD_RETRY_SECONDS`, logged as `event="usage_record_parked"`) instead of on the 1 to 300 second back-off it uses when the console is unreachable, so a backlog does not replay in bursts and still delivers once the cause is fixed. Tests: `src/usage_delivery_tests.rs`, `src/usage_outbox_tests.rs` and the console's `quota/records/server.test.ts`.
- **Failed attempts.** An attempt that ends with no output, no persisted reply and no reported tokens posts no record (`should_post_chat_usage` in `src/routes/chat/streaming.rs`). An attempt that reported tokens before failing (for example a primary that fails over) still posts its own record, so a failover turn posts one record for the primary's real tokens and one for the fallback's.
- **Missing usage.** When a stream ends without a provider usage frame (the client disconnected, or the provider never sent one), the gateway records an estimate instead of 0/0 (`crates/core/src/usage_estimate.rs`): prompt size (messages, tool calls and tool definitions) at four characters per token, plus 1,000 tokens per image part and 1,500 per PDF part, and received output size (text, tool call arguments and streamed reasoning) at four characters per token. An upstream error before any output is not estimated. The gateway does not keep draining a cancelled upstream, so a user's stop still stops spend.
- **Auxiliary calls.** Session title generation (`src/session_title.rs`), compaction summaries and Advisor reviews are metered. `gateway_core::usage_meter` (`MeteredUsage`, `AuxiliaryCall`, `record_auxiliary_usage`, `auxiliary_quota`) is the shared helper for any side call, and falls back to the same estimate. The user's quota is checked before the title model and the Advisor model are called: an over quota user gets the first line fallback title (the title call is also skipped when the console cannot answer), and a high risk tool call that needs an Advisor review is blocked rather than run unreviewed.
- **Quota.** The turn's model is checked with `quota/checks` before the upstream opens (`src/routes/chat/quota_gate.rs`), again before each follow up step of a gateway agentic loop (a console outage mid turn does not abort an admitted turn, a real denial does), and before any compaction summary call, manual or automatic. A denial is HTTP 403 with header `x-ellmgate-error-code: quota_exceeded` and body `{"error":{"code":"quota_exceeded","type":"insufficient_quota","message":"...","limit":{"name":...,"kind":"tokens"|"cost","blockedUntil":...}}}` in both wire formats. A denial after the stream has opened arrives as an `error` frame: native SSE carries `{message, code, type, limit}`, OpenAI chat completions carries the same nested `error` body, and the Responses API sends `error` then `response.failed`, both with `code` and `limit`. The gateway reads `name`, `kind` and `blockedUntil` from the `quota/checks` response (snake case and a nested `limit` object are also accepted); an older console that sends none of them still works, with the kind inferred from the reason text and the other fields `null`.
- **Suspended accounts.** When `quota/checks` denies with `code: "account_suspended"` (in a 200 body, or as a 403 carrying that code), `QuotaCheck::refusal` maps it to `ForbiddenReason::AccountSuspended`. Every route that checks quota returns HTTP 403 with header `x-ellmgate-error-code: account_suspended` and body `{"error":{"code":"account_suspended","type":"permission_error","message":"Your account has been suspended by your organisation."}}` in both wire formats: native and OpenAI chat, `/v1/responses`, the WebUI retry and edit routes (all through `evaluate_turn_policy`), and `/v1/embeddings`. A suspension found mid turn (the agentic follow up check) arrives as `error` frames on all three stream wires (`src/routes/chat/refusal_frames.rs`): native SSE `{message, code, type}`, the OpenAI nested `error` body, and Responses `error` then `response.failed` with `code: "account_suspended"`. The deny is audited as `policy_denied`.

### Advisor

The Advisor (Enterprise, `advisor` feature in the entitlement token) reviews high risk tool calls at the gateway for every client: the WebUI, the Rust engine behind the desktop app, terminal and VS Code, and any OpenAI compatible caller. No client id, agent type or request header switches it off.

- **Entitlement.** `prepare_start_stream_params` (`src/routes/chat/prepare.rs`) and the WebUI retry and edit routes (`src/routes/chat/handlers.rs`) set `advisor_entitled` from the licence alone. The gateway makes no per turn console call to decide which clients are exempt; the former `self-enforcing-clients` lookup and `AdminClient::self_enforcing_clients` are gone.
- **High risk tools.** Matching is case insensitive. The defaults are `bash`, `shell`, `run_command`, `write`, `edit`, `multiedit`, `apply_patch`, `delete` and `office_write` (`DEFAULT_HIGH_RISK_TOOLS` and `HighRiskTools` in `crates/core/src/advisor.rs`). The console Advisor configuration may add names in an optional `highRiskTools` array (`AdvisorConfigManaged::high_risk_tools`); a missing or `null` field means the defaults only, and the list can extend the defaults but never remove one. `AdvisorEvaluator::high_risk_tools` returns the merged list (the defaults alone when the configuration cannot be fetched).
- **Gate.** `advisor_reviews` and `advise_tool_calls` (`src/routes/chat/advisor_gate.rs`) are the one gate for the streaming and non-streaming paths. Whether the Advisor is enabled, and its sensitivity and model, come from the tenant's Advisor configuration (`AdminClient::advisor_config`).
- **Streaming hold.** On OpenAI compatible and Responses streams, tool call deltas are held per call index until the tool's name is known (`ToolCallHold` in `src/routes/chat/tool_call_hold.rs`). A low risk call is then flushed and streams live. A high risk call stays held until the complete tool call reaches the Advisor: if the Advisor allows it the held deltas are flushed in order, and if it blocks the deltas are discarded and never reach the client, which gets the Advisor warning instead. Held deltas that are never cleared are dropped and logged. Native SSE never streams partial tool calls, so it needs no hold.
- **Unrelated field.** The native turn's `"compaction": "client"` only stops the gateway compacting the caller's own session (see "Context and sessions policy" above). It has no effect on the Advisor or any other control.
- **Tests.** `src/routes/chat/advisor_gate_tests.rs` proves engine traffic and any other client id get the Advisor, that an Advisor block stops an engine turn, that a console listed tool is reviewed, and that no gateway source calls the old exemption endpoint. `src/routes/chat/advisor_stream_tests.rs` proves a blocked high risk call never reaches an OpenAI compatible or Responses client and an allowed one is flushed after review. Run `cargo test --lib advisor`.

### Chat audit

- **Licence.** Chat audit events (`gateway.chat.success`, `cancelled`, `error`, `policy_denied`, `quota_exceeded`) are recorded by the console in every edition, not only when the EGT grants the `observability` module. The console reports `audit_trail: true` on `GET /internal/v1/gateway/license` in every edition (`LicenseStatus.audit_trail`, `crates/core/src/admin/identity.rs`). `AuditGate::from_license` and `chat_audit_enabled` (`src/routes/chat/turn_gates.rs`) post when the flag is true, missing or unreadable, and skip only on `false`, which a current console never sends. `POST /internal/v1/gateway/audit-events` stores the row with no licence check and answers `202`.
- **Metrics.** Every event carries `record_metrics`, true only when the tenant also holds the EGT `observability` module on an Enterprise build. The console updates the `gateway_chat_total` and `gateway_chat_errors_total` metrics only when it is true, so an Audit Trail only tenant gets audit rows without dashboard metrics. A tenant with observability but no Audit Trail still posts so its chat metrics keep flowing: the console records the metrics and drops the audit row.
- **Fields.** Events carry model, provider, token counts, duration, outcome, caller IP and user agent, session id, LLM tool call count, `attachment_count` and `attachment_bytes` (stored as `attachmentCount` and `attachmentBytes` in the audit details). Content is never sent.
- **Never blocks a request, never lost to a console outage.** The event is written to the durable audit outbox (see below) on a spawned task after the stream (or after the buffered reply is handed back), on deny paths (`audit_deny`) and for `/v1/embeddings`. Delivery to the console happens in the background, so a console outage never fails or slows the chat. The `Idempotency-Key` is the event's `requestId`.
- **Tests.** `src/routes/chat/audit_gate_tests.rs` (licensed, unlicensed, older console, console error) and `crates/core/src/admin/tests.rs` (`audit_event_serializes_record_metrics_and_attachment_fields`, `license_status_audit_trail_defaults_to_none_for_older_consoles`).

### Durable audit outbox

Audit events that must not be lost are written to the gateway's PostgreSQL before they are sent to the admin console (`src/audit_outbox.rs`, `src/audit_outbox_delivery.rs`, migrations `1011_gateway_audit_outbox.sql` and `1012_gateway_audit_outbox_hardening.sql`, each with a rollback under `migrations/rollback/`).

| Event                                                            | Console route                                              | Idempotency-Key | Written                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------- | --------------- | ----------------------------------------------- |
| `gateway.chat.*` outcomes (chat, Responses, embeddings, denials) | `POST /internal/v1/gateway/audit-events`                   | `requestId`     | right after the outcome, in its own transaction |
| `gateway.tool_approval.*`                                        | `POST /internal/v1/gateway/tool-approval-audit-events`     | `approvalId`    | before the tool runs, in its own transaction    |
| `gateway.session.delete`                                         | `POST /internal/v1/gateway/session-delete-audit-events`    | `requestId`     | in the same transaction as the `DELETE`         |
| `gateway.session_retention.purge`                                | `POST /internal/v1/gateway/session-retention-audit-events` | `requestId`     | in the same transaction as each purge batch     |
| `gateway.audit.dropped` (drop summary)                           | `POST /internal/v1/gateway/audit-dropped-events`           | `requestId`     | by the worker, through the reserved slot        |

- **Table.** `gateway_audit_outbox`: `kind`, `event_key` (the idempotency key), `user_id` (nil for the system retention and drop summary events), the sealed body, `attempts`, `created_at`, `next_attempt_at` and `first_parked_at`, unique on `(tenant_id, kind, event_key)` so writing the same event twice stores it once. The body is the exact JSON the console route receives, sealed with the per-user key hierarchy and bound to the kind and key as AEAD associated data; it is posted byte for byte, so every retry carries the same body fingerprint. The events carry ids and counts only (plus caller IP and user agent for chat outcomes); no prompt, content or title is ever stored.
- **Scope.** Forced row-level security binds every row to the deployment tenant anchor (`gateway_deployment_binding`) and the request tenant, and allows reads and writes only with the transaction setting `app.audit_outbox_worker`. A user scope cannot read, change or forge rows, even its own; the gateway sets the flag only around its own outbox statements, including inside the chat delete and retention purge transactions. Migration 1012 rewrites the policy with `(SELECT gw_tenant())` and a wrapped `current_setting`, so they are evaluated once per statement rather than per row, like the other gateway policies.
- **Delivery.** A background worker per gateway process (`AuditOutbox::spawn`, started in `admin::build`) claims up to 25 due rows with `FOR UPDATE SKIP LOCKED` and moves their `next_attempt_at` 300 seconds ahead as a lease before committing, so several replicas never claim the same row. It posts them one by one with a 10 second timeout (the lease outlasts a whole batch of timed-out posts). A row is deleted only after a `200` or `202` whose body is `{"data":{"accepted":N}}`.
  - Console-wide answers stop the batch: 5xx, 401, 403, 404, 405 and any other 4xx not listed below, 408, 425, 429, a network error, a malformed reply and 409 `idempotency_key_in_progress` retry that row with jittered exponential back off (1 second doubling to 300 seconds) or the console's `Retry-After` (at most 1 hour), and the rest of the batch is released with the same delay. A console redeploy or a rotated service token therefore never parks the backlog (changed: 401, 403 and 404 used to park every row they touched).
  - Per-row answers park the row: 400, 413, 422, 409 `idempotency_key_reused` and a row that cannot be opened are kept, marked with `first_parked_at` and retried every 6 hours, logged as `audit_event_parked` or `audit_outbox_unreadable`. The drop summary alone also parks on 404, so a console without its route does not block the other events.
  - Parking ceiling: a row still refused 7 days (`MAX_PARKED_SECONDS`) after it was first parked is deleted in the same transaction that counts it as `undeliverable` in `gateway_audit_drops`, logged as `audit_event_dropped` at `error` and counted in `gateway_audit_dropped_undeliverable_total`, so parked rows can never fill the outbox. The drop summary itself is never dropped.
  - On shutdown the worker stops between posts and releases what it claimed, so the next start retries it at once. A process killed mid-batch leaves its claimed rows to be retried when the lease ends (at most 5 minutes).
  - The console keeps a durable receipt per event (`audit_ingest_receipt`, written with the audit row and kept as long as the audit trail), so a retry after any outage is answered from the original reply and never writes a second row.
- **Bounds.** At most 200,000 rows (`MAX_PENDING`, above the 100,000 usage outbox bound that stops admitting metered calls first during a console outage). Each process keeps a running estimate of the backlog (refreshed from the database every 15 seconds, raised on every write and lowered on every delete) and runs the bounded `count(*)` only once the estimate reaches 180,000 (`EXACT_COUNT_FROM`) or is unknown, so a normal write costs no count; near the cap the check is exact. When the outbox is full a new event is refused, never an old one evicted: the gateway logs `audit_outbox_full` at `error` with the kind and event key, increments `gateway_audit_refused_full_total` and counts it per kind as `outbox_full` in `gateway_audit_drops`. A refused tool approval refuses the tool call, a refused chat delete rolls the delete back and answers `503 console_unavailable`, a refused retention batch rolls that batch back (the chats wait for the next sweep), and a refused chat outcome is lost with that counted signal. Bodies above 1 MiB (the console's ingest limit) are refused before they are stored.
- **Drop summary.** `gateway_audit_drops` (forced RLS like the outbox, one row per kind and reason with `dropped`, `first_dropped_at` and `last_dropped_at`) never holds an id or content. Every 15 seconds the worker moves the counts into one `gateway.audit.dropped` event (`AuditDroppedEvent`, `summarise_drops`) and writes it to the outbox through the reserved path that skips the cap, unless a summary is still pending, so at most one is queued per replica. Counts that arrive meanwhile start a new row and go into the next summary. The console records it as a signed system audit row (`POST /internal/v1/gateway/audit-dropped-events`). `AdminClient::post_audit_dropped` posts the same event directly (default `AdminConsoleUnavailable`).
- **Metrics** (on `/metrics`, no tenant, user or key labels): `gateway_audit_enqueued_total`, `gateway_audit_delivered_total`, `gateway_audit_enqueue_failures_total`, `gateway_audit_delivery_failures_total`, `gateway_audit_parked_total`, `gateway_audit_refused_full_total`, `gateway_audit_dropped_undeliverable_total`, `gateway_audit_drop_summaries_total`, and the gauges `gateway_audit_pending`, `gateway_audit_parked_pending` and `gateway_audit_oldest_pending_seconds` (refreshed every 15 seconds). Alert on `gateway_audit_refused_full_total` or `gateway_audit_dropped_undeliverable_total` increasing, on `gateway_audit_parked_pending` above zero and on `gateway_audit_oldest_pending_seconds` growing.
- **Not in the outbox.** The session download audit stays synchronous and fail closed (a download is served only after the console accepts its audit). Session crypto audits, request logs, DLP events and trace spans keep their direct posts.
- **Tests.** `src/audit_outbox_tests.rs` (keys, sealing, payload shape, back off, answer classification, the migration and rollback, the drop summary shape), `tests/audit_outbox_db_proof.rs` (forced RLS, outage and restart, parking, console-wide refusals that park nothing, the 7 day ceiling, two replicas, shutdown release, user-scope and foreign-tenant negative controls, the capacity bound, refusals reaching the console as one summary through the reserved slot, a summary parked by an older console, the running worker), `tests/chat_session_retention_purge_db_proof.rs` (per-batch retention audits, a refused export that does not stop the sweep) and the delete transaction proofs in `src/routes/session_delete_tests.rs`. The DB proofs need `GATEWAY_TEST_DATABASE_URL` for a non-superuser, non-BYPASSRLS owner with migrations applied (`scripts/setup-test-db.sh`): `cargo test --features testing --test audit_outbox_db_proof -- --include-ignored`.

### Log shipping and trace context

- **Service Logs (Enterprise).** Only the Enterprise gateway binary ships logs: the Community gateway sets `Extensions::log_shipper` to `None` (`src/extensions.rs`), so it attaches no shipping layer, starts no worker and ignores `GATEWAY_LOG_SHIPPING_ENABLED` and `GATEWAY_LOG_SHIPPING_LEVEL`. The seam is `src/log_export_seam.rs` (`LogShippingExtension { layer, start, flush }`, `ShippingLayer`); `log_shipping.rs` in `gateway-enterprise` implements it. The Enterprise gateway ships its own operational log events to the admin console at `POST {GATEWAY_ADMIN_CONSOLE_URL}/internal/v1/gateway/logs` with `Authorization: Bearer <GATEWAY_TO_CONSOLE_TOKEN>`. The console stores them as system rows (no tenant). In the Enterprise gateway, shipping is on by default because the console URL is always configured; set `GATEWAY_LOG_SHIPPING_ENABLED=false` to turn it off. `GATEWAY_LOG_SHIPPING_LEVEL` (default `info`) sets the lowest level shipped, under the shipping layer's own fixed `info` filter; the local level (`GATEWAY_LOG_LEVEL` or the console-managed level) does not change what is shipped. The sink is `ellmgate_platform_log::ship` (`packages/platform-log-rs/src/ship/`, feature `http-sink`): a bounded queue (5000 entries, oldest dropped and counted), batches of up to 100 entries and 524,288 bytes every 5 seconds, a 10 second request timeout and no redirects. Each batch keeps one `Idempotency-Key` on every attempt and each request sends `x-ellmgate-client: gateway/<version>; api=1; rev=N` (`log_export_seam::client_identity`) and a fresh `x-request-id`. On 429, 5xx, network errors and 409 `idempotency_key_in_progress` it waits for `Retry-After`, or for jittered exponential back off from 1 second to 300 seconds, and resends the same batch. On 400 or 413 it splits the batch and resends the halves under new keys. A 401 or 403 drops the batch and waits 300 seconds; any other 4xx drops the batch. The console answers 202 `{"data":{"accepted":N}}`, or 200 with the original count for a replay. The ingest contract (byte limits, shared fixture, deduplication) is described in the admin console observability guide. Before an event is queued, the message and every string field pass through `ellmgate_platform_log::redaction::redact_text` (the credential-hygiene floor, then the full `ellmgate-secret-scan` detector in the Enterprise gateway), fields whose names contain `authorization`, `token`, `bearer`, `password`, `secret`, `cookie`, `api_key`, `apikey`, `credential`, `dpop`, `prompt`, `content`, `messages`, `body` or `completion` are dropped, and values are cut to the shared ingest limits in UTF-8 bytes (message 8,192, attribute string 2,048, attribute key 128, at most 32 attributes and 16,384 bytes of attributes in total). Events from `hyper`, `reqwest`, `h2`, `rustls`, `tower`, `tokio` and the sink itself are never shipped. Wiring: `log_shipping.rs` in `gateway-enterprise`, `src/log_export_seam.rs`, `src/log_level.rs` `init_tracing`.
- **Client identification and correlation.** `request_correlation::correlate` (`src/request_correlation.rs`, layered in `src/server.rs` outside `error_envelope::envelope_errors`) adopts an inbound UUIDv7 `x-request-id` unchanged and mints a fresh UUIDv7 for a missing or malformed value (any other UUID version is replaced). It echoes the id on every answer, adds it as `requestId` to a house error body that lacks one (an OpenAI-shaped error is left unchanged) and keeps it for the rest of the request. The id is only for correlation and logging and is never read as a session or idempotency key. Calls to the admin console carry `x-ellmgate-client: gateway/<version>; api=1; rev=N` (default header of the console client, `admin/http_support.rs`), and user-scoped console calls pass on the current request id through `request_correlation::house`. CORS allows `x-ellmgate-client` and `x-request-id` and exposes `x-request-id`. Tests: `src/request_correlation_tests.rs` and the `cors_tests` in `src/server.rs`.
- **W3C trace context.** The gateway honours an incoming `traceparent` header (version `00` only, lowercase hex, non zero trace and parent ids; anything else is ignored, `tracestate` is ignored) parsed in `extract_caller_meta` (`src/trace_context.rs`). When present, the stored `chat.request`, `provider.stream`, `message.persist` and `title.generate` spans use the incoming trace id (formatted as a UUID) and the root span's parent is the caller's span; every span carries a `request_id` attribute. Without one, the trace id stays the gateway request id. Span ids are 16 hex characters derived from the request id, and the gateway sends `traceparent: 00-<trace id>-<provider.stream span id>-01` to the provider on every OpenAI, Azure, Anthropic, Google, Vertex and Cohere chat request, including retries. Bedrock (AWS SDK) does not carry the header. `traceparent` is in the CORS allow list so the WebUI can send it.

### Local logs and the managed level

- **Filter.** `src/log_level.rs` `init_tracing` bootstraps the local filter from `RUST_LOG`, then `GATEWAY_LOG_LEVEL` (default `info`), inside a `tracing_subscriber::reload` layer (`ellmgate_platform_log::reloadable_filter`). The trusted-issuers document's optional `logging: { level, debugUntil? }` (strict `WireLogging` in `src/trusted_issuers/model.rs`, covered by the signed `revision`) is applied in `TrustSync::sync_once` right after the signed fetch and before identity provider discovery: a document with `logging` wins over the environment, one without restores the bootstrap level, and while the console is unreachable the last applied level stays. `debug` installs `info,ellmgate=debug`. A `debugUntil` that has passed applies `info`, and one still ahead reverts to `info` by itself when it passes. Tests: `src/log_level_tests.rs`, `src/trusted_issuers/logging_wire_tests.rs` (including the console golden file `fixtures/console-logging.golden.json`) and `the_trusted_log_level_applies_before_identity_provider_discovery` in `sync_tests.rs`.
- **Capability.** The gateway advertises `managed-logging-v1` in `x-ellmgate-gateway-capabilities` (`src/gateway_identity.rs`); the console refuses to save a log level while a recently synced replica does not (the admin console Settings → Logging page).
- **Outputs.** JSON lines to stdout and to `GATEWAY_LOG_DIR/gateway.log` (default `logs`), both through `RedactingMakeWriter`. The file rolls at 10 MiB or the UTC day change, keeps at most 10 rolled files and deletes rolled files older than 14 days (`ellmgate_platform_log::SizedRoller`, `Retention::default()`).
- **Levels.** A lost audit, usage or security record (audit post, embeddings usage, session crypto audit, MCP credential revocation, revocation feed signature) is `error`; routine per-request detail (provider rate-limit headers, MCP and plugin resolution, tool narrowing, turn start, trace span emission, embeddings call) is `debug`; routine refusals (a person declined a tool, the wiki needs Enterprise or the wiki feature) are `info`, like the Enterprise policy blocks.

### Integration Access Keys

`igk_…` Bearer tokens use the same chat path and managed-tool injection. Clients send `x-ellmgate-session-id: <uuid>` to group calls into one session; without it each OpenAI-compatible call is stateless, and `x-request-id` is never read as a session. OpenAI wire format is the default; see [the Ellmgate documentation](https://docs.ellmgate.ai).

Cross-reference: `packages/admin-console/src/lib/server/gateway-agent-tools/`.

### Admin console request limits

The gateway keeps its internal console calls within the console's request schemas, so an oversized request fails clearly in the gateway instead of turning into a console 400 that callers see as a 503. Lengths are counted in UTF-16 code units, the unit Zod counts (`src/utf16_limits.rs`).

| Call                                                                               | Gateway behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Where                                                            |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `mcp-servers/resolutions`, `skills/resolutions`, `declarative-plugins/resolutions` | Before any console call, the chat turn removes duplicate names (first one kept). It refuses with 400 `invalid_request_error` (`param` is `mcp_names`, `skill_names` or `declarative_plugin_names`) when a name is empty or longer than 128 characters, or when the list is over its limit: 25 MCP servers (client names or the key's default set), 64 skills, 16 declarative plugins.                                                                                                                                    | `src/routes/chat/resolve_names.rs`, `src/routes/chat/prepare.rs` |
| MCP connections                                                                    | Up to `MAX_MCP_SERVERS` (25) servers are connected per turn, the same number that can be resolved (`MAX_RESOLVED_MCP_SERVERS` in `src/routes/chat/mcp_allowlists.rs`), so no resolved server is silently dropped. Tools are still capped at 64.                                                                                                                                                                                                                                                                          | `src/mcp.rs`                                                     |
| `policy/evaluate`                                                                  | The whole prompt is sent, up to 2,000,000 units (`MAX_POLICY_PROMPT_UTF16_UNITS`), the console's schema limit; it is never truncated. A larger prompt is refused before any console call with 413 `prompt_too_large_for_policy` and the message "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts." (`GatewayError::PromptTooLargeForPolicy`). The refusal is audited and logged like a content-policy denial (`policy_denied` / `content_policy`). | `src/admin.rs` `evaluate_policy`, `policy_prompt_within_limit`   |
| `agent-tools/calls` and `agent-tools/task-resolutions`                             | Arguments over 100,000 units (`MAX_AGENT_TOOL_ARGUMENT_UTF16_UNITS`) are not sent. The model receives `Tool failed: Tool arguments are too large (at most 100000 characters)`.                                                                                                                                                                                                                                                                                                                                           | `src/admin.rs` `agent_tool_arguments_within_limit`               |
| `dlp-event` (Enterprise)                                                           | `matched_kinds` lists only the custom patterns that actually redacted text, without duplicates, in configuration order. Names outside 1 to 128 characters are left out, and the list stops at 50 entries.                                                                                                                                                                                                                                                                                                                | Enterprise content DLP (`event_matched_kinds`)                   |

## Manual validation checklist (pre-release)

Run once against a staging gateway with a real integration key:

- [ ] n8n OpenAI Chat Model: `stream: true` and omitted/`false` (`stream: false` default)
- [ ] n8n LangChain node with **Use Responses API** (non-streaming)
- [ ] LangChain tool-calling loop with `igk_` key (assistant `tool_calls` + `role: tool` follow-up)
- [ ] `POST /v1/embeddings` with `encoding_format: base64`
- [ ] `GET /v1/models/{provider}/{model}` for an allowlisted model (404 for unknown)
- [ ] Probe `/v1/audio/speech` → 501 + `not_supported`

## Local development

Requires Rust stable ≥ 1.83 and PostgreSQL 15+ (the platform minimum).

```bash
# 1. Provision the gateway role + database (idempotent; see
#    "Upgrading: provisioning the gateway DB" below, or run
#    `bun run setup:local-db` from the repo root)

# 2. Copy env
cp .env.example .env
#    Set GATEWAY_DATABASE_URL to:
#    postgresql://gateway:<password>@127.0.0.1:5432/ellmgate_gateway
#    and set GATEWAY_ENCRYPTION_KEY.

# 3. Run migrations + server
cargo run
```

### Tests

Community:

```bash
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

Integration tests (require a Postgres with migrations applied):

```bash
export GATEWAY_TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test
sqlx migrate run --database-url "$GATEWAY_TEST_DATABASE_URL"
cargo test -- --ignored
```

## Upgrading: provisioning the gateway DB

The gateway connects to PostgreSQL as a dedicated **non-superuser** role
(`gateway`) against its own database (`ellmgate_gateway`). It **fails closed**
against a superuser / `BYPASSRLS` connection, so this role is mandatory.

In the bundled Docker stack, `docker/init-databases.sh` provisions that role and
DB, but the Postgres image only runs `/docker-entrypoint-initdb.d/*` once, on
first volume init. A stack created before the gateway existed will not run the
updated script automatically, and the gateway will crash-loop on upgrade.

The script is idempotent and re-runnable. Provision an existing cluster with it:

```bash
# Primary gateway role + database (docker stack)
docker compose exec postgres bash /docker-entrypoint-initdb.d/init-databases.sh
```

The Enterprise gateway migrations also need the auxiliary roles
`gateway_role`, `hie_outbox_consumer_role` and `iop_retrieval_reader_role`.
They are provisioned by `provision-gateway-roles.sh` in `gateway-enterprise`
(Enterprise Edition only; see `README.md` in `gateway-enterprise`). The Community
gateway does not use them.

**Compose stack** (the container already has `POSTGRES_USER`, `POSTGRES_DB` and
`GATEWAY_DB_PASSWORD` in its env):

```bash
docker compose exec postgres bash /docker-entrypoint-initdb.d/init-databases.sh
docker compose up -d gateway
```

**Managed / standalone Postgres**: run the equivalent SQL as an admin role with
`GATEWAY_DB_PASSWORD` exported:

```bash
export GATEWAY_DB_PASSWORD='<password the gateway service uses>'
psql "postgres://<admin>:<adminpw>@<host>:5432/postgres" -v ON_ERROR_STOP=1 <<SQL
  DO \$\$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gateway') THEN
      CREATE ROLE gateway LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
  END \$\$;
  ALTER ROLE gateway LOGIN PASSWORD '${GATEWAY_DB_PASSWORD}';
  SELECT 'CREATE DATABASE ellmgate_gateway OWNER gateway'
    WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'ellmgate_gateway')\gexec
SQL
```

`ALTER ROLE ... PASSWORD` runs unconditionally, so re-running the script (or the
SQL above) re-syncs a rotated `GATEWAY_DB_PASSWORD`.

### Migration 0020 moved to the core set

`0020_rls_break_glass_core_tables.sql` (the owner break-glass policies on the
core chat tables) now ships in
`migrations/` and runs in both editions. Databases that already applied it
from the Enterprise set keep their ledger row; nothing re-runs. See
[migrations/README.md](migrations/README.md#rls-break-glass-for-the-core-tables-moves-to-core-0020).

### Upgrading migrations 0012–0014 (role-provisioning split)

Migrations no longer `CREATE ROLE` (the `gateway` user is `NOCREATEROLE`). If your
cluster already applied an older checksum for 0012–0014 (Enterprise
migrations), provision the roles with the Enterprise script, then repair and re-run:

`<enterprise-scripts>` is the scripts folder shipped with the Enterprise gateway.

```bash
<enterprise-scripts>/provision-gateway-roles.sh
GATEWAY_DATABASE_URL=postgres://gateway:<password>@<host>/ellmgate_gateway \
  ./scripts/repair-migration-checksums.sh
# then restart the gateway (pending 0013+ apply at startup)
```

## Design invariants

1. **No bare `Uuid` for tenant or user on the request path.** Use
   `TenantId` / `UserId`.
2. **No DB access without `ScopedDb`.** A query without the session
   variables returns zero rows.
3. **No encryption key in logs, no JWT in logs, no prompt content in logs.**
   Redact at the type level via `secrecy::SecretString` and the `Debug`
   impls on crypto types.
4. **No silent fallback between providers.** Fails typed, audited.
5. **Cross-tenant lookups return 404, never 403.**
6. **No unbounded read of an upstream body or stream.** Every read streams
   against a named cap and abandons the socket at the cap, and no upstream
   bytes travel inside the resulting error.

## Shutdown and signal handling

Signal handling lives in `src/shutdown.rs` and in-flight work tracking lives in
`src/lifecycle.rs`. `serve_gateway` in `src/server.rs` reads the drain settings
and registers the handlers, then serves and drains HTTP, and `finish_shutdown`
(`src/server.rs`) runs the rest. `server::run` builds the Tokio runtime itself
and stops it with whatever budget is left.

### Signals

All handlers are registered right after logging starts, before any worker is
spawned (`ShutdownSignals::register`, `src/shutdown.rs:221`).

| Platform             | Signal or console event                                               | Logged `reason` | Effect                        |
| -------------------- | --------------------------------------------------------------------- | --------------- | ----------------------------- |
| Linux and other Unix | `SIGTERM` (container stop, `systemctl stop`, Kubernetes)              | `terminate`     | graceful drain                |
| Linux and other Unix | `SIGINT` (Ctrl+C in a terminal)                                       | `interrupt`     | graceful drain                |
| Windows              | `CTRL_C_EVENT` (Ctrl+C, and what NSSM and WinSW send on service stop) | `ctrl_c`        | graceful drain                |
| Windows              | `CTRL_BREAK_EVENT`                                                    | `ctrl_break`    | graceful drain                |
| Windows              | `CTRL_CLOSE_EVENT` (console window closed)                            | `ctrl_close`    | short graceful drain          |
| Windows              | `CTRL_SHUTDOWN_EVENT` (system shutdown)                               | `ctrl_shutdown` | short graceful drain          |
| Windows              | `CTRL_LOGOFF_EVENT`                                                   | `ctrl_logoff`   | logged at `info`, **ignored** |

`CTRL_LOGOFF_EVENT` reaches a process running under a service wrapper whenever
any user logs off, so it never stops the gateway.

Signal handling follows these rules (`watch_signals`, `src/shutdown.rs:275`):

- The first stopping signal wins. The gateway logs `shutdown signal received` at
  `info` with a structured `reason` field. When the drain ends it logs
  `gateway shutdown complete` with the same `reason`, a `clean` flag and
  `unfinished_tasks`.
- A second stopping signal during the drain exits at once without finishing it.
  The exit code is 143 for `SIGTERM` and 130 for everything else.
- A stopping signal that arrives before the gateway starts serving (during
  migrations, provider setup and so on) exits at once with the same codes,
  because there is nothing to drain yet.
- `SIGHUP` is deliberately not handled. The gateway has no configuration
  reload, so handling it would either imply a reload that does not exist or
  override the `SIG_IGN` disposition that `nohup` sets. Run the gateway under a
  supervisor (container runtime or systemd). `SIGQUIT` and `SIGKILL` keep their
  default behaviour.

**Registration failure fails closed at startup.** If any handler cannot be
registered, the gateway logs `shutdown signal handler registration failed` at
`error` (with the signal and the I/O error kind, nothing else). It then exits
with status 1 before it binds the port. A gateway that cannot hear `SIGTERM`
would be killed mid-request whenever its platform stops it, so it refuses to
run instead of continuing with some sources missing. The earlier behaviour
treated a failed registration as a received signal and stopped the gateway
straight after start without saying why.

**A source that closes later is not a stop request.** If a registered source
closes while the gateway is running, the gateway logs it at `error` and keeps
serving on the others. If every source closes, it logs that at `error` and keeps
serving. A closed source means the signal driver failed, and turning that
internal fault into an outage would be worse than staying up. The platform's
hard stop still works.

### Drain sequence and budgets

Once a stopping signal arrives:

1. **Readiness is withdrawn.** `/ready` answers
   `503 {"status":"unavailable","dependency":"draining"}` with `Retry-After: 5`
   (`draining`, `src/routes/health.rs`). If
   `GATEWAY_SHUTDOWN_READY_DELAY_SECS` is set, the listener keeps accepting
   requests for that long so a load balancer can stop routing new traffic
   first. The delay is skipped for `ctrl_close` and `ctrl_shutdown`.
2. **Streams are cut off and the HTTP drain starts.** At the moment the drain
   starts (after any ready delay), chat streams stop reading from the provider
   (`UpstreamPump`, `src/routes/chat/stream_accounting.rs`). An agentic loop
   does not start another step. The listener closes and in-flight requests get
   the HTTP window (`drain_http`, `src/shutdown.rs`). Because streams are cut
   at the start of the window rather than its end, their bookkeeping has the
   whole window and the task window to finish. The overall drain budget starts
   here.
3. **Cut streams commit.** Each cut stream runs its normal end-of-stream
   bookkeeping, recorded as `cancelled`, and skips optional follow-up work such
   as title generation:
   - it persists the partial reply;
   - it writes the usage record to the durable usage outbox, estimated from the
     output received when the provider had not reported usage yet;
   - it settles the budget reservation with the same tokens;
   - it enqueues the audit event and the request log.
4. **Post-response tasks.** Detached writes run on the process task tracker
   (`lifecycle::spawn_tracked`, `src/lifecycle.rs:83`). These are:
   - stream persistence, title generation, budget settlement and usage
     recording;
   - streaming and deny audits, and the embeddings audit;
   - request-log writes;
   - observed MCP catalogue submission;
   - session retention sweeps;
   - wiki evidence enqueue.

   The tracker is closed and awaited for the task window (`drain_tasks`,
   `src/lifecycle.rs:60`). Tasks still running when it closes are dropped, and
   the gateway logs how many at `warn` (`unfinished`).

5. **Workers and buffers.** The evaluation worker, trusted-issuer sync, usage
   outbox worker and audit outbox worker are cancelled together, and the in-memory web access event
   queue is flushed alongside them. Each step is capped at 5 s and by what is
   left of the budget. A worker that overruns, panics or is cancelled counts as
   unclean and is logged at `warn` with its `step` name.
6. **Log shipping.** Queued log lines are flushed to the admin console
   (`LogShipper::flush`, `packages/platform-log-rs/src/ship/mod.rs:184`).
7. **Runtime stop.** The runtime gets whatever budget remains (1 s after a
   startup failure). Blocking work still running, such as web page extraction
   or DNS lookups, is abandoned.

| Reason                                           | Overall budget                                 | HTTP window                                                            | Task window                                | Configurable |
| ------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------ | ------------ |
| `terminate`, `interrupt`, `ctrl_c`, `ctrl_break` | 8 s (`GATEWAY_SHUTDOWN_DRAIN_SECS`, 2 to 3600) | 5 s (`GATEWAY_SHUTDOWN_HTTP_DRAIN_SECS`, at least 1, below the budget) | half of what is left after the HTTP window | yes          |
| `ctrl_close`, `ctrl_shutdown`                    | 4 s                                            | 2 s                                                                    | 1 s                                        | no           |

Invalid values stop the gateway at startup with an error naming the setting.
The short plan is fixed because Windows ends a console process about 5 s after
`CTRL_CLOSE_EVENT`. System shutdown is bounded by the shutdown timeouts
(`WaitToKillServiceTimeout` for services), which can be shorter than an
operator-raised budget.

**Raising the budgets.** The defaults fit inside Docker's 10 s stop timeout.
To give long streams more time, raise `GATEWAY_SHUTDOWN_DRAIN_SECS` and
`GATEWAY_SHUTDOWN_HTTP_DRAIN_SECS`. Then set the platform stop timeout
(`stop_grace_period`, `terminationGracePeriodSeconds`, or a service wrapper's
stop wait) to at least ready delay + drain budget + 2 s. On Kubernetes, set
`GATEWAY_SHUTDOWN_READY_DELAY_SECS` (about 5 s) or a `preStop` sleep so the pod
leaves the Service endpoints before the listener closes.

### What is and is not guaranteed

**Graceful stop.** These hold as long as the platform waits for the whole
budget:

- The gateway stops accepting new connections. Requests that finish within the
  HTTP window complete normally.
- A chat stream cut off at the start of the HTTP window stops reading from the
  provider and skips optional follow-up work such as title generation. It then
  writes its usage record (estimated from the output received when the provider
  had not reported usage) and settles its budget reservation with the same
  tokens.
- Usage records already in the Postgres usage outbox survive the stop. Delivery
  resumes on the next start. The same holds for audit events in the audit
  outbox; rows a worker had claimed are released when it stops. Evaluation runs that stop part-way are taken over
  when their lease expires (see
  [evaluations](https://docs.ellmgate.ai)).

**Hard kill.** These hold even after `SIGKILL`, OOM, a crash, the platform stop
timeout running out, or a second stop signal:

- **A provisional entry exists before the provider is called.** Every metered
  model call writes an encrypted provisional usage entry
  (`gateway_usage_provisional`) before it reaches the provider. Metered calls
  are chat (streamed and buffered, every agentic step), embeddings, session
  titles, compaction summaries, evaluation cases and the Enterprise Advisor.
  - The entry holds the prompt estimate, the budget reservation, the
    idempotency key of the final record, the received-output checkpoint and the
    settlement state. All of it is inside the AEAD-sealed payload, bound to the
    tenant, the user, the key and a payload version. Every write increments the
    version, takes the row only if it still holds the previous version, and
    re-seals under the new one. A payload is rejected unless its sealed version
    matches the row, so an older ciphertext put back into a row does not open.
  - The table also records the owning gateway instance.
  - If the entry cannot be written, the call is refused before the provider is
    called and its reservation is released at zero.
- **Live calls are not mistaken for abandoned ones.**
  - A chat stream runs a separate heartbeat task from before its first byte
    until its usage is committed, writing the latest received-output count
    every 30 s. It keeps beating while the stream task is blocked on a slow
    client or busy with post-stream work: DLP scan of the reply, persisting it
    and committing usage. Usage is committed before optional follow-up work
    such as first-turn title generation.
  - Auxiliary calls heartbeat every 30 s and are hard-capped at 120 s, with the
    provider open inside the cap. Evaluation case timeouts are clamped to that
    cap.
  - Every gateway process heartbeats its liveness every 30 s.
  - The sweep only takes an entry when its owning process has missed
    heartbeats for 2 minutes, or the entry itself has not checkpointed for
    5 minutes. Both windows are well beyond any live call's heartbeat.
- **Real usage is written before settlement.** On a normal finish the final
  usage record is written to the outbox first, in one transaction with the
  entry update. The reservation is then settled with the same tokens. If that
  settlement fails, the entry stays as "finalised, settlement pending" and the
  sweep settles it later with the real tokens. It never replaces real usage
  with an estimate.
- **What the sweep does with an abandoned entry.** Any replica's usage worker
  runs the sweep at startup and every minute, as its own task beside outbox
  delivery, time-boxed to 45 s. For each abandoned entry it:
  - claims the entry with a short lease and commits;
  - settles the reservation with the estimate (prompt estimate plus output from
    the last checkpoint) outside any transaction;
  - then, in a new transaction that takes the tenant lock before the row lock
    (the same order as finalising), writes one estimated usage record under the
    original key and leaves a tombstone holding the estimate.
- **Late real usage is trued up.** If the original call does finish after its
  entry was swept, finalising finds the tombstone. It queues a true-up record
  for the difference under `<key>:true-up`, even when the estimated record was
  already delivered. Real usage is therefore never lost. If the real usage is
  below the estimate, the conservative estimate stands.
- **Settlement responses are parsed.**
  - `settled` (or idempotent) counts as success.
  - `settlement_conflict` is logged at `error` as an alert; the usage records,
    including any true-up, carry the real usage.
  - `reservation_not_found` is logged as "nothing held".
  - `actual_usage_unknown` and anything unrecognised count as failures and are
    retried.
- **Failing entries are dead-lettered.** Each claim backs off exponentially
  (30 s doubling to 1 h). After 12 attempts the gateway posts a
  `gateway.usage_provisional.dead_lettered` audit event to the admin console
  (`POST /internal/v1/gateway/usage-provisional-audit-events`). The event is
  recorded in the audit trail as a system action on resource
  `gateway_usage_provisional`, with the entry id, user, attempt count, entry
  state and creation time, and nothing from the sealed payload. Only once the
  console accepts the event is the entry marked `dead`; until then it is
  retried with backoff. Dead-lettering also logs an `error` event and increments
  `gateway_usage_provisional_dead_lettered_total`. Swept tombstones and
  dead-lettered entries are purged after 30 days.

**Provider billing rule** (`provider_may_have_billed`, `resolve_unopened`,
`crates/core/src/provisional_usage.rs`). The rule is carried across retries:
if any attempt may have billed, the call counts as possibly billed.

- **Charged zero** when the request provably never reached the provider or was
  definitively refused, and no body was consumed:
  - connect, DNS or TLS failures, including connect timeouts (`map_send_error`
    checks the connect class before the timeout class);
  - local request-builder errors, Bedrock SDK construction failures, and
    Bedrock dispatch failures that never reached the provider (no HTTP
    exchange in the error chain);
  - any HTTP status response: 4xx including 404, 413, 422 and 429, and 5xx
    including 529, and Bedrock service errors;
  - an evaluation case cancelled before its provider request was sent;
  - an open whose time budget ran out while waiting between rate-limited
    attempts, with no request in flight.

  The reservation is released at zero and the entry deleted.

- **Charged the prompt estimate** when the provider may have processed the
  request:
  - timeouts after connecting, including an open time budget that ran out with
    a request in flight, Bedrock attempt timeouts and Bedrock connector
    timeouts;
  - an evaluation case cancelled while its provider request was in flight;
  - connections reset mid-send or mid-response, a body cut short after a
    success status, Bedrock response-read failures, and Bedrock dispatch
    failures after the HTTP exchange started;
  - unparseable responses, including a body after a success status that is not
    valid JSON or has the wrong shape (`json_body` and `map_body_error` in
    `src/providers/common.rs`, used by the OpenAI, Azure, Gemini, Cohere and
    Bedrock embedding paths and their response parsers);
  - any failure after a successful open, including a stream that opened and
    then errored (for example a content-filter error) with nothing received.

**Not guaranteed:**

- Streams longer than the HTTP window are cut short. Clients see a terminated
  stream and can retry against another replica.
- Output streamed after a chat stream's last checkpoint (up to 30 s of it) is
  charged at the checkpoint, not the true amount, unless the call finishes late
  and trues up.
- A sweep can settle a live call only if its process stopped heartbeating for
  2 minutes without dying. In that case the later real settlement conflicts and
  is alerted, and the true-up record carries the difference.
- Post-response tasks still running when the task window closes are dropped,
  with their count logged. Their usage is still covered by the provisional
  entry.
- Web access events not delivered within their step are lost. Log lines not
  shipped by the final flush are lost and counted as dropped by the shipper.
- Evaluation runs and inline request handlers are not tracked by the lifecycle
  task tracker. If they are cut off, their usage falls back to the provisional
  entry and the sweep.

### Windows service wrappers

No gateway installer, service wrapper or native Service Control Manager
integration ships in this repository. The supported deployment is a container
or a Linux service. Native SCM stop handling (a `windows-service` dispatcher) is
not implemented, and an SCM stop of a process that is not a service is a hard
kill.

Wrappers stop the console process with Ctrl+C, which takes the graceful path:

- **NSSM** waits only `AppStopMethodConsole` (1500 ms by default) before moving
  on and finally terminating. Set it to at least ready delay + drain budget +
  1000 ms (9000 ms for the defaults).
- **WinSW**: set `<stoptimeout>` to at least the same value.

`CTRL_LOGOFF_EVENT` stays registered on purpose. Without a handler, Windows
runs the default handler and the process exits on any user logoff. The cost:
tokio parks the console-handler thread for that event until the process exits,
so each logoff leaks one parked thread for the life of the process. Behaviour under an NSSM or WinSW logoff has not been tested.

## Configuration

See [`.env.example`](./.env.example). All secrets pass through
`secrecy::SecretString`; they never appear in `Debug` output or traces.

Token trust needs `GATEWAY_ADMIN_CONSOLE_URL`, `GATEWAY_TO_CONSOLE_TOKEN` and
`GATEWAY_CONFIG_TRUST_ANCHOR` (the config-signing key pin from the admin console,
Settings → Config signing → Copy pin value); the gateway will not start in
managed mode without the pin. `GATEWAY_ALLOW_UNSIGNED_TRUST=true` replaces the
pin for local development only. SSO is configured in the admin console. Leave `GATEWAY_OIDC_ISSUER` and
`GATEWAY_OIDC_DISCOVERY_URL` unset unless you deliberately want the static
override (see [Token trust](#token-trust)). `GATEWAY_TRUST_SYNC_INTERVAL_SECS`
tunes the poll interval.

The gateway reads no public URL setting. The MCP OAuth broker takes its origin
from the admin console's `GATEWAY_URL`, which the console returns as
`gatewayUrl` on each client record from
`GET /internal/v1/gateway/mcp-oauth-clients`. The broker binds the redirect URI
check and the launch link to that origin, never to the request `Host` header.
With no usable `gatewayUrl` it refuses the sign-in as not configured and logs
`mcp oauth sign-in refused: the admin console supplied no gateway url`; a client
registered on any other origin is refused and logged as
`mcp oauth client redirect uri is not on the gateway url the admin console supplied`
with both origins. Remove any old public URL setting from the gateway's
environment; it is ignored. See
[the broker's operator setup](https://docs.ellmgate.ai).

### Outbound proxy and extra CA

Networks that force all egress through a proxy and inspect TLS (a typical bank
setup) are configured by the gateway operator with three settings. They apply
in Community and Enterprise Edition alike. Unset, the gateway connects directly
and trusts only its built-in roots.

| Setting                                 | Value                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_OUTBOUND_PROXY`                | `https://host:port`; HTTP is accepted only in explicit development. Basic credentials go in the URL's user-information part, in front of the host: the user name and the password, each percent-encoded, joined by a colon and followed by `@`. They are never logged. A path, query, fragment or any other scheme is refused.                           |
| `GATEWAY_OUTBOUND_NO_PROXY`             | Hosts that connect directly, separated by commas or spaces: host names, domains (`corp.example`, `.corp.example` and `*.corp.example` all match the domain and every subdomain), IP addresses and CIDR ranges. `*` bypasses the proxy for everything. Ports, schemes and paths are refused. Needs `GATEWAY_OUTBOUND_PROXY`.     |
| `GATEWAY_EXTRA_CA_FILE`                 | Path to a PEM bundle of `CERTIFICATE` blocks, for example the TLS inspection root and internal CAs. They are added to the built-in roots (the bundled web PKI roots for reqwest clients, the operating system roots for Bedrock); nothing is replaced and certificate verification is never turned off.                         |
| `GATEWAY_OUTBOUND_PROXY_RESOLVES_NAMES` | `true` or `false` (default `false`). When on, a user or vendor destination the gateway cannot resolve is sent to the proxy by name instead of being refused. Needs `GATEWAY_OUTBOUND_PROXY`; any other value stops startup. Turn it on only if the proxy denies loopback, RFC 1918, link-local and cloud metadata destinations. |

**Which clients.** All of them: provider adapters including Bedrock
(`OutboundNetwork::aws_http_client`, `src/outbound/aws.rs`), web fetch, the
SearXNG index, declarative plugin calls, MCP servers, the MCP OAuth broker,
remote image URLs, JWKS and OIDC discovery, the
admin console client, trusted issuer sync, the revocation feed, evaluation
control, usage delivery, log shipping and the Enterprise extensions' outbound clients. They come from `outbound::client_builder()`
(`src/outbound/mod.rs`); `gateway-enterprise` receives the builder as a
parameter. `src/outbound/guard_tests.rs` fails if a production file in the
gateway or `crates/` builds a reqwest client another way (the Enterprise crate
has its own scan),
calls `.no_proxy()`, disables certificate or host name checks, or loads AWS
configuration without the shared HTTP client.

**Routing.** Loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) is never
proxied. Everything else goes through the proxy unless the bypass list names
it. That includes the admin console, SearXNG and internal MCP
servers, so list the internal hosts the gateway should reach directly, for
example `GATEWAY_OUTBOUND_NO_PROXY=admin-console,searxng,.svc.cluster.local`.
`https://` destinations are tunnelled with `CONNECT`, so TLS runs from the
gateway to the destination, or to the inspecting proxy, which must then present
a certificate that chains to a root in `GATEWAY_EXTRA_CA_FILE`. `http://`
destinations are sent to the proxy as absolute-form requests; reqwest does not
tunnel cleartext. The same bypass list decides the route for reqwest and
Bedrock (both use the hyper-util proxy matcher).

**Startup validation.** The settings are checked when the configuration loads.
A bad proxy URL, a bad bypass entry, a bypass list without a proxy, or a CA
file that is missing, empty, larger than 4 MiB, not PEM, holds a private key or
another block type, or holds a certificate that does not parse stops the
gateway before it serves, so it never becomes ready. The error names the
setting, for example `GATEWAY_EXTRA_CA_FILE: /etc/ellmgate/ca.pem contains no
PEM CERTIFICATE blocks`. A certificate outside its validity period only logs a
warning. The startup log line `outbound network settings` shows the proxy
address (without credentials), the bypass list and the number of extra CA
certificates.

**Ignored settings.** The gateway ignores `HTTPS_PROXY`,
`HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` and logs a warning naming any that are
set.

**SSRF and DNS rebinding behind the proxy.** For destinations a user or a
vendor can choose, the gateway resolves the name itself, checks every answer,
and pins the checked address, so the proxy never resolves the name again:

- Web fetch (`src/web/fetch.rs`), declarative plugin calls
  (`src/declarative/reqwest_executor.rs`), remote image URLs
  (`src/openai_media.rs`, fetched by the web fetcher under the tenant web
  access policy, every redirect hop checked) and MCP OAuth endpoints taken from vendor metadata
  (discovery, registration, token and revocation through
  `EgressGuard::send`, `src/routes/mcp_oauth/egress.rs`) apply their policy or
  allowlist to the host name, refuse private, loopback, link-local, CGNAT,
  documentation, multicast and metadata addresses (including IPv4-mapped and
  transition forms), and refuse a name the gateway cannot resolve, even when
  the request would go through the proxy.
- A proxied hop then goes through `outbound::send_pinned`
  (`src/outbound/pinned.rs`): for `https://` it sends `CONNECT <checked-ip>:<port>`
  and runs TLS over the tunnel with the host name for SNI and certificate
  verification (web roots plus `GATEWAY_EXTRA_CA_FILE`); for `http://` it sends
  an absolute-form request to `http://<checked-ip>:<port>/…` with the original
  `Host:` header. If the proxy refuses one checked address, the next is tried.
  A bypassed hop connects directly to the same checked addresses.
- A rebinding name is resolved once per hop, and only that answer is used, so a
  second, private answer never reaches the proxy.
- Admin-configured destinations keep the earlier rule: provider base URLs
  (`providers::common::validate_base_url`) and MCP server URLs may name an
  `https://` host that only the proxy can resolve; a cleartext provider URL
  still needs a resolved internal address.
- **The operator's proxy must deny loopback, RFC 1918, link-local
  (`169.254.0.0/16`, `fe80::/10`) and cloud metadata destinations** (and the
  other private ranges above). The gateway pins what it checks, but admin
  configured destinations that only the proxy resolves, and any client that
  can reach the proxy directly, depend on that rule.
- By default, user and vendor destinations need DNS resolution on the gateway
  host: in a network where only the proxy can resolve external names, web
  fetch, remote images, declarative calls and MCP OAuth refuse those names.
  `GATEWAY_OUTBOUND_PROXY_RESOLVES_NAMES=true` (operator opt-in) sends such a
  name to the proxy by name instead (`CONNECT host:port`, or absolute form with
  the name for `http://`). The policy, allowlist and host name rules and the
  private-literal refusals still apply, and names the gateway can resolve are
  still checked and pinned. Even with it on, metadata host names, `.internal`
  names and single-label names are never sent to the proxy by name
  (`outbound::name_may_go_to_proxy`). With it on, the proxy's deny rule above
  is what stops other internal-only or rebinding names, so turn it on only when
  the proxy enforces it.
- MCP OAuth calls that do not go through the proxy are also resolved, checked
  and pinned (`EgressGuard::send`), like the other direct hops.
- Every proxied hop has one deadline that covers connecting, the response and
  reading the body (`send_pinned` and `send_by_name` take it): the web fetch
  timeout, the declarative call timeout, 15 seconds for remote images (which
  also bound the whole download, status check and body included) and 10
  seconds for MCP OAuth.

**Bot hosts** have their own operator settings with the same shape
(`ELLMGATE_BOT_OUTBOUND_PROXY`, `ELLMGATE_BOT_OUTBOUND_NO_PROXY`,
`ELLMGATE_BOT_EXTRA_CA_FILE`, and proxy credentials from
`ELLMGATE_BOT_OUTBOUND_PROXY_CREDENTIALS_FILE`), read by the supervisor and
every adapter.

# Integration key rotation

Run `bun packages/gateway/scripts/integration-key-rotation.ts` from a client-side scheduler with `GATEWAY_URL` as an HTTPS origin, `INTEGRATION_KEY_FILE`, and optional `INTEGRATION_KEY_OVERLAP_SECONDS`. The script keeps the key it sent in a private `<INTEGRATION_KEY_FILE>.rotate.pending` file until the new token is written, so a lost reply is retried with the same key. It polls `GET /api/v1/integration-access-keys/current/rotation-status` and, only when the administrator-configured interval is due, creates a rotation with `POST /api/v1/integration-access-keys/current/rotations` (body `{"overlapSeconds"}`, header `Idempotency-Key` of 16 to 128 URL-safe characters, required). The first call answers `200` with `{"data": {"plaintextToken"}}` and no `Location`; a retry with the same key and body answers `200` with the same token (the console keeps an encrypted receipt for the overlap window); the same key with a different `overlapSeconds` answers `409 idempotency_key_reused`. Every reply carries `Cache-Control: no-store`; a missing or malformed key, or an `overlapSeconds` above 86400, is `400 invalid_request`. The gateway forwards the key to `POST /internal/v1/gateway/integration-access-key-rotations`, which answers the same way (`src/routes/integration_rotation.rs`, `src/admin/admin_client_1.rs`). It reads both replies from the `data` envelope, refuses anything else, and atomically replaces the local key file with mode `0600`. It requires POSIX private-file ownership and directory-sync semantics. Ellmgate does not store scheduled plaintext credentials; the caller must run this polling process and protect its local key file. A `locked` invocation logs that condition and leaves the lock intact: after verifying the recorded scheduler PID is absent, an operator may remove the private `<INTEGRATION_KEY_FILE>.rotate.lock` file as the scheduler user before retrying.
