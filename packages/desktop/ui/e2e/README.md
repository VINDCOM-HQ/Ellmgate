# Web app journeys (Playwright)

These specs open the Desktop UI in a browser through the test-only Vite harness (`e2e/harness/`, `bun run e2e:server`) and drive it against a live engine. Each journey is one user-visible flow; helpers stay out of the spec files.

## How the folder is arranged

| Path                        | What lives there                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `journeys/<area>/*.spec.ts` | The specs, one folder per product area: `launch`, `composer`, `model-choice`, `preferences`, `project-rail`, `nav-rail`, `session-header`, `workspace-files`, `connection-status`         |
| `pages/`                    | Page objects that know how to reach and operate a part of the UI (composer, dialogs, menus, pickers, models, projects, session header, settings, sidebar, status, file tree)              |
| `support/harness.ts`        | The `test` and `expect` every spec imports, with the suite's fixtures                                                                                                                     |
| `support/dom-hooks.ts`      | All `data-component`, `data-slot` and `data-action` hooks the suite targets (`dom`, `settingsControl`, `forProject`, row and keybind helpers)                                             |
| `support/engine.ts`         | Engine client factory, the worktree the engine reports, the platform shortcut modifier and route builders                                                                                 |
| `support/*.ts` (rest)       | Non-UI helpers: endpoints, routes, browser storage seeding, the project store, scratch projects, sessions, transcripts, JSON paths, settling. Pure helpers carry a `*.test.ts` run by bun |

A spec never writes a raw selector or storage key: the hook goes in `support/dom-hooks.ts`, the key in `support/browser-storage.ts`, and the interaction in a page object.

## Fixtures from `support/harness.ts`

| Fixture                              | Scope  | Gives you                                                                                                                                            |
| ------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worktree`                           | worker | Directory the engine reports from `GET /api/v1/workspace/paths`                                                                                      |
| `worktreeSlug`                       | worker | That directory encoded for the URL                                                                                                                   |
| `engine`                             | test   | SDK client bound to `worktree`                                                                                                                       |
| `openSession(sessionId?)`            | test   | Seeds the project rail and default model in storage, navigates to the session route and waits for the composer                                       |
| `inScratchProject(body, { extra? })` | test   | Creates a throwaway git project (plus optional `extra` rail entries), opens it, passes `{ root, routeSlug, openSession }` to `body`, then deletes it |

## Commands (run in `packages/desktop/ui`)

| Task                  | Command                                                                |
| --------------------- | ---------------------------------------------------------------------- |
| Everything            | `bun run test:e2e`                                                     |
| A single area or file | `bun run test:e2e -- journeys/preferences/shortcuts.spec.ts`           |
| Filter by title       | `bun run test:e2e -- -g "Reset to defaults restores custom shortcuts"` |
| List the tests only   | `bun run test:e2e:list`                                                |
| Playwright UI mode    | `bun run test:e2e:ui`                                                  |
| Open the last report  | `bun run test:e2e:report`                                              |
| Sandboxed local run   | `bun run test:e2e:local`                                               |
| Helper unit tests     | `bun run test:e2e-helpers` (included in `bun run test`)                |
| Type-check the suite  | `bunx tsgo -p e2e/tsconfig.json --noEmit`                              |

`test:e2e:local` (`script/e2e-local.ts`, `script/e2e-engine.ts`) builds `ellmgate-engine` with `insecure-test-storage`, or takes the binary from `ELLMGATE_E2E_ENGINE`, and runs it in a temporary sandbox: home, XDG, AppData, the managed directory and storage keys all live under a temp folder and the real OS keystore is never touched. It then seeds a session over the engine API. The engine sends no CORS headers, so the browser talks to it through the harness proxy at `/__engine` (`script/vite-engine-proxy.ts`).

Environment variables: `PLAYWRIGHT_SERVER_HOST` and `PLAYWRIGHT_SERVER_PORT` locate the engine (default `localhost:4096`); `PLAYWRIGHT_PORT` sets the harness port (default `3333`); `PLAYWRIGHT_ENGINE_PROXY_PREFIX` turns on the proxy; `ELLMGATE_E2E_SANDBOX_DIR` and `ELLMGATE_E2E_SANDBOX_TOKEN` let cleanup remove workspaces the engine created.

## House rules for specs

- Import `test` and `expect` from `support/harness.ts`, not from `@playwright/test`.
- Title each test as a sentence describing what the user sees, for example `"Delete clears the sidebar shortcut"`.
- Leave nothing behind: `withSession` and `withSessions` delete their sessions, `inScratchProject` deletes its project, and workspaces the engine made go through `cleanupTestProject`.
- Wait with web-first assertions or `expect.poll`, never fixed sleeps; when only the server changes, poll it through `engine`.
- Press shortcuts with `shortcutModifier` so the suite runs on macOS and elsewhere.
- Target elements by role, label or a hook from `support/dom-hooks.ts`, never by CSS class.
- Limits are 60 s per test and 10 s per assertion (`playwright.config.ts`); use `test.setTimeout` for journeys that wait on a model.
