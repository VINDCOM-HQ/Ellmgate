# @vindcom/platform-core

The shared TypeScript base package for Ellmgate, used by both the community and enterprise editions: Zod schemas and API contracts, credential and crypto helpers, the device enrolment client used by Desktop and VS Code, and the managed-config transform. The agent itself (enrolment trust, provisioning, heartbeats, sandboxing, MCP) is the Rust engine in `packages/ellmgate-engine`.

This package is community-safe: everything in it ships in the Community Edition. Enterprise Edition capabilities are loaded through fail-closed seams and are not part of this package.

**Stack:** TypeScript + Zod | **Runtime:** Bun (some modules also run browser-side or in admin-console Node)

## Module map

```mermaid
flowchart TB
  subgraph Core["packages/platform-core/src/"]
    direction TB
    Config["config/<br/><sub>EnterpriseConfig transform, ConfigTransform</sub>"]
    Security["security/<br/><sub>credential keystore, encryption, HKDF,<br/>config-integrity, config-signature, rate-limiter,<br/>role-matching, sandbox policy, secret scan</sub>"]
    Usage["usage/<br/><sub>LicenseChecker</sub>"]
    Enrollment["enrollment/<br/><sub>protocol, console URL,<br/>engine enrolment client + flow</sub>"]
    Agents["agents/<br/><sub>orchestrator/code-review/security-review/<br/>test-writer/documentation prompts +<br/>EnterpriseAgents loader</sub>"]
    Schemas["schemas/<br/><sub>Zod schemas: LlmConfig, Policy, Role,<br/>TokenLimit, TokenUsage, License,<br/>managed-*</sub>"]
    Support["api/ http/ auth/ pricing/<br/>assistant/ branding/ plugins/declarative/ web/"]
  end

  subgraph Seams["Fail-closed seam targets (NOT here)"]
    EntCore["enterprise-core<br/><sub>OIDC, scanner-suite, audit upstream,<br/>observability engines</sub>"]
  end

  subgraph Consumers["Consumers"]
    Vscode["VS Code extension"]
    Desktop["desktop"]
    Admin["admin-console"]
    App["app / webui"]
  end

  Vscode --> Core
  Desktop --> Core
  Admin --> Core
  App --> Core
  Admin -. dynamic import .-> EntCore

  classDef core fill:#10b981,color:#fff,stroke:#065f46
  classDef seam fill:#4f46e5,color:#fff,stroke:#312e81
  classDef cons fill:#0ea5e9,color:#fff,stroke:#075985
  class Core,Config,Security,Usage,Enrollment,Agents,Schemas,Support core
  class Seams,EntCore seam
  class Consumers,Vscode,Desktop,Admin,App cons
```

## Subsystems

### Config transform (`config/`)

Fetching, verifying and applying managed configuration is done by the Rust engine (`POST /api/v1/provisioning/applications`); `enrollment/engine-provision.ts` maps its answer for the clients.

| Module             | Purpose                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `EnterpriseConfig` | Transforms the bootstrap and config contracts into Ellmgate's config shape. It does not fetch or verify. |
| `ConfigTransform`  | Browser-safe normalisation used by the transform step and the admin console                              |

### Device enrolment client (`enrollment/`)

Shared by Desktop and the VS Code extension; none of it verifies trust (the Rust engine does). `protocol.ts` and `console-url.ts` hold the wire schemas and the canonical console URL used by the admin console. `enrollment-target.ts` parses enrolment links and console addresses and previews the host (punycode, international and mixed-script warnings) with no network call. `engine-enrollment.ts` is a transport-agnostic, Zod-validated client of the engine's `/api/v1/device-enrollment` endpoints that keeps refusal codes and drops engine text. `enrollment-flow.ts` runs one host-then-fingerprint confirmation at a time. `engine-provision.ts` maps `POST /api/v1/provisioning/applications` results. The `mak`, `ed25519-key` and `user-key-*` modules carry the machine-attestation and per-user device key wire formats shared with the admin console. See [device enrolment lifecycle](https://docs.ellmgate.ai).

### Licence checks (`usage/`)

`LicenseChecker` is client-side soft enforcement of licence tier/status/features from heartbeat responses (warn or block new sessions). The gateway is the only usage recorder, and `POST /api/v1/device/usage` returns 410 Gone.

### Credential security (`security/`)

The posture is fail-closed: if the OS keystore is unavailable, secrets are refused rather than written to disk.

| Module                                             | Purpose                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `credential-keystore`                              | Generic per-credential OS keystore for provider API keys and OAuth tokens, so secrets never land on disk even encrypted. Uses `keychain-helper-client` on macOS and `win-credential-manager` on Windows.                                                                                                             |
| `encryption`                                       | AES-256-GCM at-rest primitive (12-byte IV, 128-bit tag).                                                                                                                                                                                                                                                             |
| `hkdf`                                             | HKDF-SHA256 key derivation (RFC 5869 / NIST SP 800-56C).                                                                                                                                                                                                                                                             |
| `config-integrity`                                 | HMAC-SHA256 for local tamper checks.                                                                                                                                                                                                                                                                                 |
| `config-signature`                                 | Ed25519 config signatures (`x-ellmgate-config-signature`): sign, verify against a pinned anchor, endorsement chain for rotation, nonce and key id helpers. Frozen cross-language vectors in `config-signature-fixtures/`.                                                                                            |
| `upn-mismatch`                                     | UPN drift detection.                                                                                                                                                                                                                                                                                                 |
| `rate-limiter`                                     | Token-bucket limiter (in-memory `create()` or Redis-backed `createDistributed()`).                                                                                                                                                                                                                                   |
| `role-matching`                                    | Maps a user's IdP/Entra group IDs to the roles whose group allowlist they satisfy.                                                                                                                                                                                                                                   |
| `sandbox-policy`                                   | Sandbox policy schema shared with the admin console. The OS sandbox itself is enforced by the Rust engine.                                                                                                                                                                                                           |
| `secret-scan`                                      | Fixed credential-hygiene redaction floor (provider keys, PEM, JWT, Bearer, URL credentials, credential assignments) for the admin console log, error and export paths; a byte-identical boot copy lives in `packages/admin-console/scripts/vendor/`. The full scanner is Enterprise (`@vindcom/enterprise-core-ee`). |
| `url-validation`, `pinned-https-transport`, `pkce` | URL sanitisation and SSRF protection, certificate-pinned HTTPS transport, PKCE helpers.                                                                                                                                                                                                                              |

### Agent prompt definitions (`agents/`)

`EnterpriseAgents` loads the markdown prompts shipped beside it and returns agent config objects (name, description, mode, prompt, permission map). These extend the default agent set (build, plan, general, explore).

| Prompt               | Agent                                                             |
| -------------------- | ----------------------------------------------------------------- |
| `orchestrator.md`    | Master coordinator; delegates to sub-agents, never edits directly |
| `code-review.md`     | Code review agent                                                 |
| `security-review.md` | Security review agent                                             |
| `test-writer.md`     | Test authoring agent                                              |
| `documentation.md`   | Documentation agent                                               |

The Community orchestrator prompt names no Enterprise-only tools (`test/orchestrator-prompt.test.ts`).

### Schemas (`schemas/`)

The Zod schemas the admin console, clients and gateway contracts read and write, including `LlmConfig`, `Policy`, `Role`, `TokenLimit`, `TokenUsage`, `License`, `EnrollmentToken` and the `managed-*` resource schemas. Community ships no schema for an Enterprise feature's own config: `ManagedConfigSections.Extensions` carries Enterprise extension sections as named JSON objects next to the Shadow AI catalogue, and each Enterprise package validates its own section. Use `z.infer<typeof Schema>` for type derivation.

### Supporting subsystems

`api/` (agent to admin-console contracts and the retry rules: `retry-policy.ts` holds the idempotent-method check, `Retry-After` parsing with `cappedRetryAfterMs`, which caps the wait at one hour (`RETRY_AFTER_CAP_MS`) and never gives up on a larger value, and the backoff rule the declarative interpreter and the console's outbound clients share; OAuth token endpoint calls never retry and are single `fetch` attempts), `http/` (request headers, the `ApiError` class and `error-body.ts`, the Zod house error envelope `ErrorResponse`/`ErrorBody` with its builders `errorBody`, `errorEnvelope` and `errorResponse`, its readers `parseErrorResponse`, `readErrorResponse`, `errorMessageOf` (which shows `details.issues` for a validation failure), `errorCodeOf` and `errorDetailsOf`, and the generic code per status; it is checked against `test/fixtures/error-envelope/error-response.json`, the fixture the Rust `ErrorResponse` uses too), `auth/` (auth mode, community clients and tokens, re-authentication), `pricing/`, `assistant/` (compaction prompt, context usage), `branding/` (the fixed Ellmgate app name and ASCII logo, not configurable), `plugins/declarative/` (declarative plugin manifests), `web/` (build tooling for the static website and docs images: `web/csp.ts` hashes inline scripts and styles in a build, refuses inline event handlers and `javascript:` URLs, builds the shared static-site Content-Security-Policy from each site's extra sources and writes the nginx include; `web/error-pages.ts` holds the fixed copy for the 404 and other error pages both sites build and checks the nginx `error_page` mapping) and `testing/` (test-only corpora and guards; production code may not import it). `package.json` `exports` resolves `./testing/*` only under the `types`, `bun` and `ellmgate-testing` conditions and maps it to `null` otherwise, so a production bundler cannot import it; Node-run Playwright suites opt in with `NODE_OPTIONS=--conditions=ellmgate-testing` (`packages/desktop/ui/package.json`, root `test:playwright` scripts). The VS Code bundle also refuses `@vindcom/platform-core/testing/*` in its esbuild plugin (`sdks/vscode/esbuild.js`).

The runtime seam readers in `security/runtime-seams.ts` (`readSeam`, used by `keychain-helper-client`, `config/managed-paths` and `security/test-isolation`) are gated on the bundle-time constant `ELLMGATE_RUNTIME_SEAMS`. The seams work only when it is exactly `true`: the bun test preload (`testing/test-runtime-preload.ts`, used by platform-core and the VS Code extension) sets it through `enableRuntimeSeamsForTests()`, and an undefined value closes them; a bundle that defines it `false` (the VS Code extension always does, through `hostDefines()` in `sdks/vscode/esbuild.js`) drops the reader, so `readSeam` returns `undefined`, `TestIsolation` stays off and `protected-path` accepts only root-owned folders.

`security/keychain-helper-client.ts` treats every install as managed. A managed client has exactly one candidate, `/Library/Application Support/ellmgate/bin/ellmgate-keychain-helper` (`MACOS_PACKAGE_HELPER_PATH`, installed by the Ellmgate pkg in a root-only `0755` chain), refuses every helper off macOS as the Rust client does, and then requires the Ellmgate release code signature. `security/protected-path.ts` walks the folder chain from `/` with `lstat`, refuses symbolic links, group- or other-writable folders and folders not owned by root (root-owned sticky folders such as `/tmp` are refused too, as in the Rust walk), and reads macOS ACLs with `/bin/ls -lde`: a principal may contain spaces (`^\s*\d+:\s+(.+?)\s+(?:inherited\s+)?(allow|deny)\s+(\S+)`), and any numbered entry it cannot parse makes the path untrusted.

`security/release-executable.ts` (`ReleaseExecutable.trustedPath`) is the TypeScript port of the Rust `release_executable::verify_release_executable` for clients that cannot call Rust, used by the VS Code extension before it launches the engine or terminal client. It accepts only the package-installed binary (`/Library/Application Support/ellmgate/bin/` on macOS, `/usr/bin/` on Linux, `<Program Files>\Ellmgate\` on Windows), requires an administrator-controlled folder chain and file (`inspectTrustedFile` with root as the only owner on macOS and Linux, plus the Linux user-namespace check; `security/windows-executable-probe.ts` and `security/windows-sddl.ts` on Windows, with PowerShell taken from the process's validated drive-root `SystemRoot`/`windir` folder rather than a fixed `C:` path, applying the Rust owner and DACL rules to SDDL read through .NET), and on macOS the release team signature. `ReleaseExecutable.trustedLaunchPath` also verifies the helpers the engine runs from its own folder, `ellmgate-netproxy` and, on Windows, `ellmgate-sandbox` (`engineHelpers`). Failures end with "Install the Ellmgate package from your administrator." `security/password-handoff-file.ts` (`PasswordHandoffFile.create`) writes a one-line secret of at most 1024 bytes for the TUI's `--password-file` into a private folder (Unix: `mkdtemp` `0700` in `userRuntimeFolder()`, file `0600` created `wx`; Windows: `<LocalAppData>\Ellmgate\terminal-handoff\<random>` created with a protected DACL for only the user and SYSTEM) and returns an idempotent `dispose` that removes the file and folder. `security/user-runtime-folder.ts` returns the OS per-user private folder (`/run/user/<uid>` on Linux, `getconf DARWIN_USER_TEMP_DIR` on macOS, only when it is a non-link folder owned by the user with mode `0700`), falling back to `/tmp`, without reading the environment.

## Imports

This package exposes every file directly:

```ts
import { ManagedPaths } from "@vindcom/platform-core/config/managed-paths"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
```

## Testing

```bash
cd packages/platform-core && bun test
```

On macOS, use a checkout under a private folder and the default per-user temporary directory. Helper integrity tests check the entire path, so a shared writable ancestor like `/private/tmp` causes an early rejection. `test/credential-keystore.test.ts` exercises the keystore through a disposable helper. Keep unrelated tests such as `test/agent-modules.test.ts` free of module-wide keystore mocks so they can run in the same Bun process.

Tests are co-located (`*.test.ts`) or under `test/`, and cover provider id normalisation, request-envelope encryption, config signatures, heartbeat integrity, sandbox policy, URL validation and pricing. `test/ts-trust-removed.test.ts` and `test/legacy-cli-removed.test.ts` are repository guards that keep deleted code deleted.
