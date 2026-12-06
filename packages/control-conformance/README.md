# Control conformance

Proves that each control an administrator sets in the admin console is enforced on real traffic. A case sets a control through the console API, sends a turn through each surface it lists, and checks what the client received, what the engine did and what the model provider was sent.

The full design, including the edition cells and the CI and hook wiring, is in [the Ellmgate documentation](https://docs.ellmgate.ai).

## Two lanes

| Lane            | Provider                                                                                | Assertions                                    |
| --------------- | --------------------------------------------------------------------------------------- | --------------------------------------------- |
| `deterministic` | A scripted fake provider (`src/upstream`) that answers exactly what the case scripts    | Exact                                         |
| `live`          | Real OpenAI (`gpt-6-luna`) and Anthropic (`claude-haiku-5-5`) through a recording relay | Pass rate over several runs, with a threshold |

Both lanes record every request the provider receives, so a case can prove a secret or a blocked prompt never left the gateway.

## Surfaces

| Surface       | Stands in for                    | Code                                                                                      |
| ------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| `integration` | Integrations with an access key  | `/v1/chat/completions`, `/v1/responses` or `/v1/embeddings` (`src/runner/integration.ts`) |
| `webui`       | The WebUI                        | Signed-in sessions API with device proof (`src/webui`)                                    |
| `engine`      | The TUI, Desktop app and VS Code | The real Rust engine, built with test storage (`src/engine`)                              |
| `console-api` | Console API callers              | The case's `steps`, as the owner, a principal, an app token or no one (`src/console`)     |
| `bot`         | Bot host adapters (Enterprise)   | `bot` steps through the Enterprise bot lane hook found via `editions.json` (`src/bot`)    |

Expectations are looked up by `<cell>@<surface>`, `*@<surface>`, `<cell>`, then `*`. Engine expectations can also state `toolsFailed`, `toolsSucceeded`, `toolsNeverRun`, `approvalsRequested`, `approvalOffers`, `approvalRefusals`, `secretBlocked`, `secretDetected` and `secretFindingKinds`; an engine request can set `engineTurn` (no model, no agent, an effort variant, scripted approval replies and steps after the first approval). Any expectation can state `mcpCalls` and `webRequests`, checked against the fakes' journals.

- **Principals** (`principals`): extra local users with roles and a department, created and signed in by the harness and removed afterwards. Console steps and chat requests act as one with `as` (`src/console/principals.ts`, `src/runner/hooks.ts`).
- **Steps-only cases**: a case on a chat surface with `steps` and no `request` checks `upstreamRequests`, `upstreamIncludes` and `upstreamExcludes` against the provider journal of everything the provider received during the case, and fails, naming the fields, on any other chat outcome field it cannot check (`journalFailures` and `uncheckedWithoutRequest` in `src/runner/assert.ts`).
- **Console steps** (`steps`): console calls with `as`, `auth` (`session` or `bearer`), `csrf`, `expectStatus`, `expectErrorCode`, `expectBody` and `expectAudit`, plus `refresh` (engine or gateway) and `waitMs` steps (`src/console/steps.ts`).
- **Engine fixtures and calls** (`engineProfile`, engine steps): files and `PATH` folders inside the engine's throwaway profile, allowlisted engine variables, a local config and permission override (`localConfig`, `permissionOverride`), engine API steps (`GET`, `POST`, `PUT`, `PATCH` and `DELETE`, with a body, captured path segments and `expectErrorCode`), `{ "refresh": "engine-restart" }`, which restarts the engine on the same profile and signs it in again, `{ "recoveryKey": "rotate" }`, which signs a recovery key rotation offline with the recovery key the stack kept from first-run setup and captures the new key id (`src/stack/recovery-key.ts`), and `{ "consoleDeviceRoutes": "down" | "up" }`, which makes the console's device configuration routes answer 503 as an unreachable console does and brings them back (`src/stack/device-outage.ts`); console and engine steps can poll with `until` (`src/engine/fixture.ts`, `src/console/steps.ts`, `src/stack/stack.ts`).
- **Request kinds and earlier requests** (`request.kind`, `request.input`, `request.repeat`, `request.before`): chat, Responses or embeddings requests on the integration surface, and requests sent before the checked one for request-count and rate limits, checked with `priorStatuses` or each item's `expectStatus`, and a client system prompt override (`request.systemOverride`, the WebUI turn's `systemOverride` or Responses `instructions`) (`src/runner/integration.ts`, `src/runner/execute.ts`).
- **Attachments** (`messages[].attachments`): generated PNG, PDF and text fixtures, sent as data URLs on the integration surface and as turn attachments on the WebUI, and remote image URLs served by the web fake (`src/case/fixtures.ts`, `src/runner/attachments.ts`).
- **Headers** (`expectHeaders`): response header checks on chat expectations and console steps (`src/case/header-check.ts`).
- **Licence** (`{ "licence": "deactivate" }` or `{ "licence": "community" }`): deactivates the licence or moves to the Community licence for the rest of the case; the cell's licence is restored before the teardown (`src/console/steps.ts`, `src/runner/execute.ts`).
- **Clock** (`{ "clock": { "advance": "PT2H" } }`): moves the console, gateway and engine test clocks forward together, and fails while any of them has none (`src/stack/clock.ts`, `src/stack/clock-drivers.ts`).
- **Verified builds**: each engine and gateway build is copied to a feature-named folder of the stack's own (`<state>/builds/<bin>-<features>`) and checked for the cell's features before it starts (the engine under its start guards, the gateway by a marker only its `test-clock` module compiles in); a copy another build replaced in the shared cargo folder is relinked and built again (`src/stack/verified-build.ts`).
- **Enrolment**: the engine is enrolled as a managed device with a console enrolment link before it signs in, inside its throwaway profile (`src/engine/enrol.ts`).
- **Pinned gateway**: every gateway is pinned to the stack console's config signing key (`GATEWAY_CONFIG_TRUST_ANCHOR` from `/api/v1/enrollment-deployment`), so it consumes the signed revocation feed; a case can ask for an unpinned gateway with `GATEWAY_ALLOW_UNSIGNED_TRUST` in `gatewayEnv` (`src/stack/gateway-trust.ts`).
- **Owner credentials**: the owner's console session and its WebUI and engine tokens are kept in the stack state across runs, reused until near expiry on the stack clock and renewed with the refresh grant, and an engine restart offers the held and then a refreshed token before any password sign-in, so back-to-back runs stay inside the console's sign-in limit; an engine is always handed a token with at least 15 minutes left, and a kept engine is signed in again before a case when the stack clock moved or its token is about to run out (`needsFreshSignIn` in `src/stack/stack.ts`); a 429 that still happens is waited out once (`Retry-After`) and reported (`src/stack/owner-tokens.ts`, `src/stack/sign-in-limit.ts`).
- **Sandbox lane** (`needs`, `knownGapPlatforms`, `engineFiles`): the Windows sandbox helper and the egress proxy are built and staged beside every engine copy (`src/engine/helpers.ts`), cases name what they need from the host and skip with the reason when it is missing (`src/engine/sandbox-needs.ts`), a known gap can be limited to platforms (coverage shows it as `platform-gap`, which keeps the coverage gate red like any known gap), an engine expectation checks the files a turn left in the profile, and an engine file step can remove a profile file or set JSON fields in it to tamper with signed state (`src/runner/engine-files.ts`); `{{engine:root}}` and `{{fake:web}}` name the profile root and the web fake.
- **Machine-scope engine lane** (`needs: ["machine-scope"]`): a Linux engine built in a container, enrolled at machine scope with root-owned `/etc/ellmgate` machine policy pinned to the stack console and a bulk enrolment token passed on standard input, then served as an unprivileged user and signed in as the owner; skipped with a reason on Windows pre-commit, without Docker and with `CONFORMANCE_MACHINE_LANE=off` (`src/engine/machine-lane.ts`, `src/engine/machine-session.ts`, `machine-lane/`).
- **Bot lane** (`bot` steps, Enterprise): a real bot host replica in a Linux container, enrolled with a registration token and driven through a fake chat platform adapter; skipped with a reason without Docker, on Windows pre-commit and in a Community tree (`src/bot`).
- **Stack extension** (extension blocks, Enterprise): an Enterprise pack can declare extra case blocks, entitlement grants and persona tools in its manifest (`contributes`) and run extra services through a hook found via `editions.json` (the pack's `conformance-stack-extension.ts` hook script, `STACK_EXTENSION_HOOK_FILE`, typed by `StackExtensionHook` and exported as `@ellmgate-ai/control-conformance/extension`). The harness passes the blocks through opaque, creates the databases and secrets the hook declares, scrubs and scans those secrets, gives the console and gateway the hook's environment, tracks its sidecar on the `extension` port and calls its `prepare` before each case with blocks (`src/extension`).
- **Identity provider fake** (`idp`): an OpenID Connect provider with discovery, JWKS, an authorise endpoint that signs the scripted user in with no prompt and a token endpoint (code with PKCE, refresh), signing with a key pair made when it starts and on the stack clock (`src/fakes/stack-clock.ts`), so its tokens stay valid after a clock step; `{{fake:idp}}` is its issuer, so a case configures it as the Enterprise external identity provider, and a principal declared with `"idp": { "user": ... }` signs in through it for its WebUI and engine tokens instead of holding a console account (`src/fakes/idp.ts`, `src/fakes/idp-client.ts`, `src/console/principals.ts`).
- **Captures by match**: a capture can take its value from the first list item whose fields match (`"where": { "in": "data", "matches": { ... } }`), so it never depends on list order (`capturedValue` in `src/console/checks.ts`).
- **Fakes** (`mcp`, `web`): a streamable HTTP MCP server over throwaway TLS and a web host that serves SearXNG searches and, as the gateway's outbound proxy, scripted pages, which may answer POST for a service the gateway posts to, such as an attachment scanner; an MCP server can also serve a text `feed` to GET, for a console download such as a threat feed (`src/fakes`). They start with the stack when a case in the run scripts them.

## Edition cells

Each case states what it expects in each cell. The Community pack declares the `community` cell. The Enterprise pack (found through `editions.json`, never imported) adds `enterprise-community-licence` and `enterprise`. Community cases written for `*` must hold in every cell.

## Commands

```bash
bun run controls up                       # start the local stack (Docker Postgres and Redis, console, fakes)
bun run controls run                      # deterministic lane, every cell
bun run controls run --lane live          # live lane, needs CONFORMANCE_OPENAI_API_KEY and CONFORMANCE_ANTHROPIC_API_KEY
bun run controls run --lane all --cell community --case community.content-filter.blocks-matching-prompt
bun run controls run --no-live --cell community --case-glob "community.mcp.*"   # fake lane only, never reads live keys
bun run controls run --no-live --area console-rbac   # cases proving controls in a catalogue area (or cases/<area>)
bun run controls status
bun run controls down                     # stop everything and remove the containers and state
bun run controls scan-leaks --report r.json  # check the stack folder, report and logs for harness secrets and tokens
bun test --isolate src                    # unit tests (no services)
```

The stack keeps running between runs, so the pre-commit hook only restarts what changed. State, logs and the result cache live in `%LOCALAPPDATA%\ellmgate-control-conformance` (or `$HOME/.cache/...`, or `CONFORMANCE_STATE_DIR`), never in the repository.

Each state folder is a separate stack: with `CONFORMANCE_STATE_DIR` set the stack gets its own block of ports (from 20000, or `CONFORMANCE_PORT_BASE`) and its own container names, so several agents can run cases at once. Share builds with `CONFORMANCE_CARGO_TARGET_DIR` and `CARGO_INCREMENTAL=0`.

## Writing a case

A case is a `*.case.json` file under `cases/` (Community) or the Enterprise pack's `cases/`. Secrets are never written literally: use `{{synthetic:aws_access_key}}`, `{{synthetic:openai_key}}`, `{{synthetic:github_pat}}`, `{{synthetic:anthropic_key}}` or `{{synthetic:canary}}`, which are generated fresh for each run. Other placeholders: `{{model:primary}}`, `{{model:advisor}}`, `{{model:thinking}}` (a `provider:model` reference; `{{model:advisor.providerId}}` and `{{model:advisor.modelId}}` give each part, for example for a routing rule's target model) and `{{capture:<name>}}` (from a setup step's `capture`, or the presets `userRoleId`, `developerRoleId`, `globalAdministratorRoleId`, `ownerUserId`, `primaryModelConfigId`, `advisorModelConfigId` and `thinkingModelConfigId`, the console row ids of the built-in roles, the owner and the provisioned models), and `{{owner:password}}` for an owner step-up. A principal's request can set `"signIn": "before-steps"` so its WebUI sign-in or integration key exists before the steps run. The fake lane provisions three scripted models: `primary`, `advisor` and `thinking`, whose id ends in `-thinking` so the gateway treats it as a self-hosted reasoning model and sends the turn's reasoning effort to the provider while the model has no reasoning flag (`fakeModelId` in `src/upstream/script.ts`); a case can instead set the model's flag (`PATCH /api/v1/models/{{capture:primaryModelConfigId}}` with `"modelOptions": { "reasoning": true }`), which decides for any model (`cases/engine/personas/effort-default-sent.case.json`, `cases/models/reasoning-flag-decides-effort-*.case.json`); the live lane maps all three to the provider's live model.

`proves` lists the catalogue ids (`controls/*.controls.json`) the case proves; `bun run controls coverage` fails while any catalogued control has a surface with no case, named test or written waiver.

Principals and fakes add `{{principal:<name>.id|email|password|role<n>|departmentId}}`, `{{fake:mcp.<server>}}` and `{{fake:mcpSecret}}`. The full guide, with the console step reference, is in [Writing cases](https://docs.ellmgate.ai).

`covers` lists the source globs the control depends on. The pre-commit hook runs a case only when a staged path matches them. A case marked `knownGap` documents a control that does not hold yet: it reports `GAP` without failing, and fails once it starts passing so the marker is removed.
