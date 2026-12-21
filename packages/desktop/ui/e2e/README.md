# Web app journeys (Playwright)

These specs open the Desktop UI in a browser through the test-only Vite harness (`e2e/harness/`, `bun run e2e:server`) and drive it against a live engine. Each journey is one user-visible flow; helpers stay out of the spec files.

`bun run e2e:server` builds the harness into `e2e/harness/dist` (ignored by git, never shipped) and serves the bundle with `vite preview`, which also runs the engine proxy. The suite used to run against the Vite dev server, which serves the app as about 720 separate source modules on every page load; on the 4-core Windows CI runner, two workers loading that module graph while the engine walked the repository kept the lazily loaded session page from rendering within the 10 s assertion budget and delayed engine calls passing through the same server. The bundle is what Desktop ships, and a page load fetches a few chunks.

## How the folder is arranged

| Path                        | What lives there                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `journeys/<area>/*.spec.ts` | The specs, one folder per product area: `launch`, `composer`, `model-choice`, `preferences`, `project-rail`, `nav-rail`, `session-header`, `workspace-files`, `connection-status`                                                     |
| `pages/`                    | Page objects that know how to reach and operate a part of the UI (composer, dialogs, menus, pickers, models, projects, session header, settings, sidebar, status, file tree)                                                          |
| `support/harness.ts`        | The `test` and `expect` every spec imports, with the suite's fixtures                                                                                                                                                                 |
| `support/dom-hooks.ts`      | All `data-component`, `data-slot` and `data-action` hooks the suite targets (`dom`, `settingsControl`, `forProject`, row and keybind helpers)                                                                                         |
| `support/engine.ts`         | Engine client factory, the worktree and home folder the engine reports, the platform shortcut modifier and route builders                                                                                                             |
| `support/*.ts` (rest)       | Non-UI helpers: endpoints, routes, browser storage seeding, the project store, scratch projects, sessions, transcripts, JSON paths, settling. Pure helpers carry a `*.test.ts` run by bun                                             |
| `support/offered-models.ts` | `offerTestModels(page)` answers `GET /api/v1/providers` in the browser with the models in `support/test-models.ts`, so model and send journeys also work against an engine without the fake model; they call it before `openSession`  |
| `support/file-search.ts`    | `fileSearchAnswered(page, query)` waits for the engine to answer the file search for a typed query (palette and @ mention journeys); the engine walks the whole repository for each search                                            |

A spec never writes a raw selector or storage key: the hook goes in `support/dom-hooks.ts`, the key in `support/browser-storage.ts`, and the interaction in a page object.

## Fixtures from `support/harness.ts`

| Fixture                              | Scope  | Gives you                                                                                                                                                                                                             |
| ------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worktree`                           | worker | Directory the engine reports from `GET /api/v1/workspace/paths`                                                                                                                                                       |
| `worktreeSlug`                       | worker | That directory encoded for the URL                                                                                                                                                                                    |
| `engine`                             | test   | SDK client bound to `worktree`                                                                                                                                                                                        |
| `openSession(sessionId?)`            | test   | Seeds the project rail and default model in storage, navigates to the session route, waits for the engine to answer the workspace paths and the session transcript (`support/session-load.ts`), then for the composer |
| `inScratchProject(body, { extra? })` | test   | Creates a throwaway git project (plus optional `extra` rail entries), opens it, passes `{ root, routeSlug, openSession }` to `body`, then deletes it                                                                  |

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

`test:e2e:local` builds a debug Engine with `--features testing,insecure-test-storage` or uses the binary in `ELLMGATE_E2E_ENGINE`. Before serving, `script/e2e-local.ts` checks that the Engine reports both isolated machine policy and test storage. If either warning is missing, rebuild the prebuilt binary with both features or unset `ELLMGATE_E2E_ENGINE` to let the harness build it. This keeps the host's enrolment and OS keystore out of the test.

The harness creates a small Git project with the files used by the search and mention journeys. The Engine home, temporary stores, storage keys, managed directory and project all belong to that run's sandbox (`script/e2e-engine.ts`). The harness seeds a session and creates and deletes a checkpoint to warm the snapshot store. The browser reaches the Engine through `/__engine`.

## Scripted fake model

`test:e2e:local` starts `script/e2e-fake-gateway.ts`, a small Bun server on a random loopback port that speaks the gateway turn protocol the engine uses (`POST /api/v1/sessions/{id}/turns`, answered as a `text/event-stream` of `turn.text.appended`, `turn.usage.reported` and `turn.finished`). It needs a per-run random bearer token and refuses every other path. The reply is scripted: when the last user message contains `Reply with exactly: <token>` it answers `<token>`, otherwise it answers `Scripted e2e reply.`; prompt tokens are estimated at four characters each, so the context meter has figures. Compaction and title requests go through the same endpoint and get the same reply.

The harness sets `ELLMGATE_ALLOW_LOCAL_HTTP=true` on its debug Engine so it can reach this loopback fixture. See `script/e2e-fake-gateway.ts` and `script/e2e-local.ts`.

Environment variables: `PLAYWRIGHT_SERVER_HOST` and `PLAYWRIGHT_SERVER_PORT` locate the engine (default `localhost:4096`); `PLAYWRIGHT_PORT` sets the harness port (default `3333`); `PLAYWRIGHT_ENGINE_PROXY_PREFIX` turns on the proxy; `ELLMGATE_E2E_SANDBOX_DIR` and `ELLMGATE_E2E_SANDBOX_TOKEN` let cleanup remove workspaces the engine created.

## House rules for specs

- Import `test` and `expect` from `support/harness.ts`, not from `@playwright/test`.
- Title each test as a sentence describing what the user sees, for example `"Delete clears the sidebar shortcut"`.
- Leave nothing behind: `withSession` and `withSessions` delete their sessions, `inScratchProject` deletes its project, and workspaces the engine made go through `cleanupTestProject`.
- Wait with web-first assertions or `expect.poll`, never fixed sleeps; when only the server changes, poll it through `engine`.
- Workers share the test Engine's event stream. While opening the header menu in the seeded project, `pages/session-header.ts` dismisses only the sticky approval notification from a parallel scratch project that can cover the menu button. The approval remains pending for its own test to decide.
- The session view shows nothing until the engine has answered the workspace paths and the transcript. Under a parallel run those answers can take most of the 10 s assertion budget, because the engine serves the whole repository, so wait for the responses (as `openSession` does) before asserting on the page. File results come from the same walk, so a journey that picks a searched file waits for `fileSearchAnswered` before looking for the row. Policy screenshots are taken with animations disabled and the caret hidden.
- A new chat holds Enter until its working folder has loaded (the folder answer arrives after the composer shows), so `submitComposer` waits for the composer's folder button to reach `data-state="resolved"` before typing. `holdProjectFolder` in `support/session-load.ts` holds that request to test the wait itself (`composer/send-and-reply.spec.ts`).
- Press shortcuts with `shortcutModifier` so the suite runs on macOS and elsewhere.
- Target elements by role, label or a hook from `support/dom-hooks.ts`, never by CSS class.
- Limits are 60 s per test and 10 s per assertion (`playwright.config.ts`); use `test.setTimeout` for journeys that wait on a model.
