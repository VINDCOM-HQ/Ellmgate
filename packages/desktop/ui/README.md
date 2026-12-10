# Ellmgate Desktop UI

`@ellmgate-ai/desktop-ui` is the Solid.js chat UI of the Ellmgate Desktop app (Tauri). It was `packages/app` until 2026-11; it has no standalone web build and is loaded only by `packages/desktop` (`src/shell/desktop-root.tsx` mounts `AppBaseProviders` + `AppInterface`).

**Stack:** Solid.js + Vite + Kobalte + TailwindCSS

## Architecture

```mermaid
flowchart TB
  subgraph App["packages/desktop/ui/src/"]
    direction TB
    Entry["app.tsx<br/><sub>AppBaseProviders + AppInterface</sub>"]
    Pages["pages/chat.tsx<br/><sub>Main chat page</sub>"]
    subgraph Ctx["context/ (Solid.js providers, one folder per domain)"]
      SDK["engine/<br/><sub>Engine connection, engine client, per-directory client</sub>"]
      Sync["workspace/ + conversation/<br/><sub>Workspace store, sessions and messages</sub>"]
      Local["turn-setup/ + composer/<br/><sub>Agent and model choice, in-memory composer drafts</sub>"]
      Brand["enterprise-branding.tsx<br/><sub>Fixed Ellmgate defaults</sub>"]
      Models["models/ + workbench/ + preferences/<br/><sub>Model catalog, panes and tabs, user preferences</sub>"]
    end
    subgraph Voice["Voice components (Web Audio + Web Speech)"]
      LVO["live-voice-overlay"]
      VND["voice-note-dialog"]
      VCtl["voice-controls"]
      VOrb["voice-orb"]
      VSet["voice-settings-panel"]
      VTr["voice-transcript"]
    end
    Comp["components/<br/><sub>Reusable UI</sub>"]
    CBar["CompactionBar<br/><sub>Compaction progress UI</sub>"]
    Hooks["hooks/"]
    Utils["utils/"]
  end

  subgraph Surfaces["Surfaces"]
    Desktop["Desktop (Tauri sidecar)"]
  end

  Entry --> Pages
  Pages --> Ctx
  Pages --> Voice
  Pages --> Comp
  Pages --> CBar
  Pages --> Hooks
  Pages --> Utils
  Desktop --> App

  classDef surfaces fill:#0ea5e9,color:#fff,stroke:#075985
  classDef admin fill:#4f46e5,color:#fff,stroke:#312e81
  class Desktop surfaces
  class App,Entry,Pages,Ctx,SDK,Sync,Local,Brand,Models,Voice,LVO,VND,VCtl,VOrb,VSet,VTr,Comp,CBar,Hooks,Utils admin
```

## Provider Layers

`src/app.tsx` mounts the context providers in layers, outermost first:

| Layer                        | Providers (`src/context/`)                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `AppBaseProviders`           | `locale/locale.tsx`, theme, dialogs, markdown/code/diff renderers                                 |
| `EngineLayer`                | `engine/engine-connection.tsx`, `engine/engine-client.tsx`; remounts when the engine URL changes  |
| `EnterpriseLayer`            | `enterprise-branding.tsx`                                                                         |
| `WorkspaceStoreProvider`     | `workspace/workspace-store.tsx`                                                                   |
| `WorkbenchLayer`             | `preferences/`, `actions/`, `release/`, then `workbench/`, `models/`, `approvals/`, `alerts/`     |
| `pages/project-scope.tsx`    | `engine/directory-client.tsx`, `conversation/conversation-store.tsx`, `turn-setup/turn-setup.tsx` |
| `ChatLayer` (per chat route) | `files/file-store.tsx`, `review/review-notes.tsx`, `composer/composer-draft.tsx`, `voice.tsx`     |

Routes are unchanged: `/`, `/auth/callback`, `/:dir` and `/:dir/session/:id?`.

## Voice Features

Voice capabilities are built on the browser-native Web Audio + Web Speech APIs:

- **live-voice-overlay** — Full-screen live voice conversation surface
- **voice-note-dialog** — Capture a voice note that gets transcribed and submitted
- **voice-controls** — Inline controls embedded in the composer
- **voice-orb** — Animated audio-reactive orb
- **voice-settings-panel** — Voice/STT/TTS settings (including neural voice selection)
- **voice-transcript** — Live transcript surface

Dictation (Ctrl+M or the composer microphone) uses `@ellmgate-ai/ui/hooks/speech-recognition`. It stops after 10 seconds without a result, after 2 minutes, and when the window is hidden or loses focus; it never restarts after an automatic stop. The live voice overlay listens continuously while open but still stops on hidden or blur. Composer drafts live in memory only (`src/context/composer/memory-draft.ts`) and are never persisted. See [the Ellmgate documentation](https://docs.ellmgate.ai).

## Compaction Progress

`CompactionBar` renders compaction progress in Desktop, mirroring the TUI compaction indicator.

## Enterprise Features

When running in enterprise mode (via the Desktop app or TUI):

- **Fixed identity** — `enterprise-branding.tsx` holds fixed Ellmgate defaults; no branding, theme or CSS is delivered from the admin console
- **OpenRouter warning** — One-time toast when OpenRouter provider is selected in enterprise mode

## Development

```bash
# From repo root
bun install

# Desktop shell with this UI on Vite (port 1420)
bun run dev:desktop
```

## Unit Testing

```bash
NODE_ENV=test bun run --cwd packages/desktop/ui test:unit
```

`bunfig.toml` preloads `@ellmgate-ai/ui/testing/solid-preload` and then `happydom.ts`. The Solid preload (`packages/ui/src/testing/`) compiles `.tsx`/`.jsx` with `babel-preset-solid` (DOM output, the same preset `vite-plugin-solid` uses) and serves the browser build of `solid-js`, `solid-js/store` and `solid-js/web` in place of the server build Bun resolves by default. Bun cannot compile Solid JSX natively: Bun 1.3 emitted `React.createElement` and Bun 1.4 emits `jsxDEV` imports from `solid-js/jsx-dev-runtime`, which Solid does not export. `packages/ui` and `packages/webui` use the same preload.

## E2E Testing

Playwright starts a test-only Vite harness automatically via `webServer` (`bun run e2e:server`, `e2e/harness/`: its own `index.html`, `entry.tsx` and a browser `Host` in `browser-host.ts`). Playwright runs the harness as a production bundle (built into the git-ignored `e2e/harness/dist` and served with `vite preview`); `bun run e2e:dev` serves it on the Vite dev server for interactive work. The harness is never shipped. UI tests need an ellmgate backend (defaults to `localhost:4096`).

```bash
bunx playwright install
bun run test:e2e:local
bun run test:e2e:local -- --grep "settings"
```

The suite layout (journeys under `e2e/journeys/`, page objects under `e2e/pages/`, fixtures and helpers under `e2e/support/`) is described in `e2e/README.md`. The pure helpers in `e2e/support/` have bun unit tests, run by `test:e2e-helpers` as part of `test:unit`.

Environment options:

- `PLAYWRIGHT_SERVER_HOST` / `PLAYWRIGHT_SERVER_PORT` (backend address, default: `localhost:4096`)
- `PLAYWRIGHT_PORT` (harness port, default: `3333`)
- `PLAYWRIGHT_BASE_URL` (override base URL, default: `http://localhost:<PLAYWRIGHT_PORT>`)
