# Context, sessions and language end-to-end check (test only)

This recipe drives a throwaway Ellmgate stack through the gateway (the web app and integration path) and the real Rust engine (the TUI, Desktop and VS Code path) and checks the Language & Style policy, automatic compaction and overflow handling, web app session retention, the formatter removal and the security of the Context and sessions page.

It must never run against a developer's or customer's real services.

## The throwaway stack

Start everything on free ports with throwaway data, never the development database or Redis:

1. Postgres (`pgvector/pgvector:pg17`) with database names containing `test`: one for the Admin Console and one for the gateway, owned by a non-superuser `gateway` role. Run `packages/gateway/scripts/provision-gateway-roles.sh` against it.
2. Redis 7.
3. The Admin Console from source with `ADMIN_CONSOLE_DOTENV_DISABLED=1`, `bun --env-file=/dev/null` and every `.env` key overridden to point at the throwaway services (`ACTIVATION_SERVER_URL` set to an unused loopback address such as `http://127.0.0.1:9`: a development build left blank uses the live activation service, so the loopback address keeps start-up licence checks local and failing fast). Run `scripts/startup.ts` first for the migrations, then `vite dev`. Enable `E2E_WIKI_FIXTURE=1` so an admin session can be minted from the `vite dev` harness endpoint `POST /__e2e/wiki-fixture/sessions` (`packages/admin-console/scripts/vite-e2e-wiki-fixture.ts`; no build serves it). Seed the fixture tenant (`eeeeeeee-0000-4000-8000-e2e0000000e1`) as the licensed Enterprise deployment tenant with config and audit signing secrets, a role that maps the `admin` group to the `admin` permission, and the test users. Set `GATEWAY_URL` to `proxy.ts`, so the engine reaches the gateway through it; the console does not start without `GATEWAY_URL`.
4. The gateway built into a scratch `CARGO_TARGET_DIR` and started with `env -i` from a scratch directory. Point it at the console with `GATEWAY_ADMIN_CONSOLE_URL` and `GATEWAY_ALLOW_INSECURE_OIDC=true`; leave every `GATEWAY_OIDC_*` variable unset so the gateway takes its trusted issuers from the console (the console's local issuer, audience `ellmgate-gateway`; minted tokens carry the fixture tenant as `tid`). If the fixture enables an identity provider, the gateway accepts console-issued tokens only for the console chat and assistant client ids and allow the mock model's host with `GATEWAY_ALLOWED_PROVIDER_HOSTS=127.0.0.1`, `GATEWAY_ALLOW_PRIVATE_PROVIDER_HOSTS=true` and `GATEWAY_ALLOW_HTTP_PROVIDER_HOSTS=true`.
5. `mock-llm.ts` (`MOCK_LLM_PORT`) registered in the console as two `openai-compatible` models, `mock-small` and `mock-compactor`.
6. `proxy.ts` (`PROXY_PORT`, `PROXY_TARGET` set to the gateway). It forwards everything and records the `x-ellmgate-*` request and response headers.
7. The engine built with `--features insecure-test-storage` into the same scratch target (see `scripts/engine-web-access-e2e/README.md`), started with `env -i`, an isolated `HOME`, XDG directories, `ELLMGATE_MANAGED_CONFIG_DIR`, `ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR`, `ELLMGATE_ADMIN_CONSOLE_URL`, `ELLMGATE_SERVER_PASSWORD` and `ELLMGATE_DISABLE_AUTOCOMPACT=1` (the managed policy must win over it). Sign the user in with a token from `mint-token.ts <tenant> <user> ellmgate-tui` sent as `PUT /api/v1/sign-in`, then call `POST /api/v1/provisioning/apply`. Every engine call carries the engine API v1 handshake (`x-ellmgate-client: tui/<version>; api=1; rev=1`) and the working directory as a percent-encoded `x-ellmgate-workspace` header (`lib.ts` `engineHeaders`). The checks read the managed compaction policy from `GET /api/v1/settings/effective`, follow `session.context.compacted` and `session.changed` (`compactingSince`) on `GET /api/v1/events`, and expect a turn that overflows with auto-compaction off to fail with the turn error code `context_length_exceeded`.

`mint-token.ts` and `mint-console-session.ts` run with the throwaway console's environment. The second mints a console session with no groups, for the non-administrator checks.

## The mock model

| Behaviour          | How                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Styled reply       | A user message containing `STYLE` returns `style-reply.ts`: em and en dashes, smart quotes and an ellipsis in prose, a fenced block and inline code                       |
| System messages    | Every request is recorded (`GET /__log`); a user message containing `ECHO_SYSTEM` replies with the system messages                                                        |
| Usage and overflow | Reported prompt tokens are `perMessageTokens` times the non-system message count. Above `contextLimit`, or with `forceOverflow`, it answers 400 `context_length_exceeded` |
| Summary model      | A request carrying the gateway or engine compaction prompt returns a `## Compaction Summary` naming the model, after `summaryDelayMs`                                     |

`POST /__control` changes those values and `POST /__reset` clears the log and restores the defaults. Streaming replies are sent five code points per chunk, so the gateway's stream cleaner sees characters split across chunks.

Custom models have no context limit in the console catalogue (the gateway and engine use 128,000 context and 8,192 output), so the checks reach the 50% threshold through the reported usage rather than a small window.

## Running the checks

`checks.ts` takes a JSON context file and, optionally, section names (`language`, `gateway-context`, `engine-context`, `retention`, `formatters`, `memory`):

| Key                                                 | Meaning                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| `admin_url`, `gateway_url`, `mock_url`, `proxy_url` | Throwaway service URLs                                               |
| `engine_url`, `engine_password`, `directory`        | The test engine's address, server password and working directory     |
| `engine_managed_dir`                                | The engine's managed config directory                                |
| `engine_disable_autocompact_env`                    | The `ELLMGATE_DISABLE_AUTOCOMPACT` value the engine was started with |
| `tenant_id`, `user_a`, `user_b`                     | The fixture tenant and the two gateway users                         |
| `token`, `second_token`                             | Gateway tokens for `user_a` and `user_b`                             |
| `non_admin_session`                                 | Output of `mint-console-session.ts`                                  |
| `admin_db_url`, `gateway_db_url`                    | Superuser URLs of the throwaway databases                            |
| `small_model`, `compaction_model`                   | `mock-small` and `mock-compactor`                                    |

```bash
bun --env-file=/dev/null scripts/context-language-e2e/checks.ts /path/to/context.json
```

The script prints `PASS` or `FAIL` per check and a summary, and exits non-zero on any failure. The `agents-md` section builds its git and plain project directories in a fresh scratch directory from `packages/platform-core/src/testing/scratch-dir.ts` and removes it when the section ends. Expected prompt blocks and cleaned replies come from `packages/platform-core` (`toSystemPromptBlock`, `cleanText`), so the gateway's Rust port is checked against the TypeScript definition. Policy changes wait 32 seconds for the gateway's 30 second policy cache.

The gateway claims the retention sweep for an hour per tenant, including sweeps that find no retention set. Restart the gateway before the `retention` section so its sweep is the first one.

## Teardown

Stop the console, gateway, mock model, proxy and engine, remove the throwaway containers and their volumes, and delete the context file, scratch directories, keys and minted tokens. Check that the developer's keychain, `~/Library/Application Support/ellmgate`, the development database, Redis, Admin Console and gateway are unchanged.
