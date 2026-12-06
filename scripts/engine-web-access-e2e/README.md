# Engine web access end-to-end check (test only)

This recipe drives the real Rust engine (the TUI, Desktop and VS Code path) against a throwaway Ellmgate stack and checks web access governance from the engine's side: category pack download and verification, gateway search and fetch, local refusals, shell egress reporting, threat feed pickup and, on macOS, network-layer enforcement through the sandbox proxy.

It must never run against a developer's or customer's real services.

## The insecure test storage build

The engine normally keeps its local storage keys in the operating system's secure storage (the macOS login keychain). A throwaway run cannot use that without writing into the developer's keychain, so this check uses a separate test build:

```bash
cargo build -p ellmgate-engine --features insecure-test-storage
```

- The `insecure-test-storage` feature keeps storage keys as plain files in the directory named by `ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR` (an absolute path).
- The feature is off by default and is not enabled by CI, packaging or any release build. A normal build cannot select this storage in any way.
- When it is active the engine logs a warning at start-up. A binary built with this feature must never ship.

Build it into a scratch `CARGO_TARGET_DIR` so it does not replace the binaries a developer is running.

## The throwaway stack

Start everything on free ports with throwaway data, never the development database or Redis:

1. Postgres (`pgvector/pgvector:pg17`), with database names containing `test`, and `packages/gateway/scripts/provision-gateway-roles.sh` run against it.
2. Redis 7 and the pinned SearXNG image with `docker/searxng/settings.yml`.
3. The Admin Console with `ADMIN_CONSOLE_DOTENV_DISABLED=1`, `bun --env-file=/dev/null` and every `.env` key overridden to point at the throwaway services. Enable `E2E_WIKI_FIXTURE=1` so an admin session can be minted from the `vite dev` harness endpoint `POST /__e2e/wiki-fixture/sessions` (`packages/admin-console/scripts/vite-e2e-wiki-fixture.ts`; no build serves it). Mark the tenant licensed (Enterprise, for threat feeds).
4. The gateway started with `env -i` from a scratch directory, with `GATEWAY_WEB_SEARCH_URL` pointing at SearXNG and `GATEWAY_WEB_CATEGORY_PACK_DIR` at `packages/web-categories/pack`.
5. `mock-llm.ts` as an OpenAI-compatible model registered in the throwaway console. A user message of the form `TOOL:<name> <json>` makes it call that tool.
6. The test engine with an isolated `HOME`, `ELLMGATE_MANAGED_CONFIG_DIR`, `ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR`, `ELLMGATE_ADMIN_CONSOLE_URL` and `ELLMGATE_SERVER_PASSWORD`. Sign the test user in by minting a token with `mint-token.ts` (run with the throwaway console's environment) and sending it to the engine with `PUT /api/v1/sign-in` as `{"bearer": "<token>"}`. Every engine call carries the engine API v1 handshake (`x-ellmgate-client: tui/<version>; api=1; rev=1`) and a percent-encoded `x-ellmgate-workspace` header; tool calls are read from the reply's `tool_call` blocks, approvals are answered with `POST /api/v1/approvals/{approvalId}/decision`, and the managed web access policy is read from `GET /api/v1/settings/effective`.

Enable blocked categories (at least `gambling`) in the throwaway console's Web Access policy before running the checks.

## Running the checks

`checks.py` takes a JSON context file:

| Key                                | Meaning                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `admin_url`                        | Throwaway Admin Console URL                                                                          |
| `session`                          | The object returned by the e2e fixture endpoint (`sessionId`, `csrfToken`, `tenantId`)               |
| `engine_url`, `engine_password`    | The test engine's address and server password                                                        |
| `directory`                        | Working directory for the engine session                                                             |
| `managed_dir`                      | The engine's managed config directory (where it keeps the downloaded category and threat feed packs) |
| `user_id`                          | The signed-in test user's id                                                                         |
| `searxng_url`                      | Throwaway SearXNG URL                                                                                |
| `search_query`, `category_queries` | Queries used to find a result in a blocked category                                                  |
| `feed_url`                         | Optional. A small public HTTPS domain list at a pinned commit, for the threat feed checks            |
| `sandbox`                          | Optional, macOS only. `true` runs the sandbox and proxy checks                                       |

```bash
python3 scripts/engine-web-access-e2e/checks.py /path/to/context.json
```

The script prints `PASS` or `FAIL` per check and a summary, and exits non-zero on any failure. It never prints hosts in a blocked category or on a threat feed: they appear as short SHA-256 fingerprints. The threat feed check removes existing feeds first and waits for the engine to see no feed, so it can be re-run on the same stack.

If general search returns 503, SearXNG has usually had every general engine rate-limited by repeated runs. Wait a few minutes and run again.

## Teardown

Stop the console, gateway, mock model and engine, remove the throwaway containers and their volumes, and delete the context file, keys and minted tokens. Check that the developer's keychain, `~/Library/Application Support/ellmgate`, the development database, Redis, Admin Console and gateway are unchanged.
