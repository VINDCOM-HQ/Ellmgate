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

# Ellmgate Desktop

`@ellmgate-ai/desktop` is the native Ellmgate client for Windows, macOS and Linux. A Tauri 2 shell hosts the shared SolidJS interface (`@ellmgate-ai/desktop-ui` in `packages/desktop/ui`, and `@ellmgate-ai/ui`) and starts the Rust `ellmgate-engine` as a sidecar, so a user gets a local agent without installing anything else. The full design is in [Desktop App Architecture](https://docs.ellmgate.ai).

## Working on it

Install workspace dependencies once from the repository root with `bun install`. Then, inside `packages/desktop`:

| Command                             | What it does                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `bun run dev:app`                   | Stages the sidecars, then opens the native window against the Vite server on port 1420 (the root alias is `bun run dev:desktop`) |
| `bun run stage-sidecars`            | Builds the debug sidecars and copies them into `src-tauri/sidecars/` (see below)                                                 |
| `bun run tauri dev`                 | Opens the native window against already staged sidecars                                                                          |
| `bun run dev`                       | Starts only the Vite server, without the native shell; it is also Tauri's `beforeDevCommand`                                     |
| `bun run tauri build`               | Produces `dist/` and the platform installers                                                                                     |
| `bun run test`                      | Runs the Bun tests in `test/`                                                                                                    |
| `bun run typecheck`                 | Type-checks `src/` with `tsgo`                                                                                                   |
| `bun run generate:installer-assets` | Redraws the installer art and licence text from the brand masters and `licence.md` (see below)                                   |

`bun run dev:app` first runs `bun run stage-sidecars` (`scripts/stage-dev-sidecars.ts`), and only then `tauri dev`. Staging runs before Tauri starts, because Tauri waits only 180 s for the Vite server it launches through `beforeDevCommand` and the first Rust builds of a fresh clone take several minutes; `bun run dev` itself starts only Vite. It builds a debug engine of the checked-out edition and a debug terminal client (except for macOS targets), so they accept a local `http://localhost` development console the way `bun run dev:tui-rs` does (a release engine refuses it with `insecure-console-url`), and the network proxy for `TAURI_ENV_TARGET_TRIPLE`, `RUST_TARGET` or the host, and copies them into `src-tauri/sidecars/` with their target suffix. On macOS it signs the engine and also places the engine, the proxy and the keychain helper beside the debug app, because the macOS bundle carries no sidecars. Target names and paths live in `scripts/sidecar/targets.ts`; the build steps live in `scripts/sidecar/builders.ts`, which builds the engine, terminal client and network proxy through the shared `scripts/dev-sidecars.ts` at the repository root, the same builder as the TUI and VS Code dev flows, so the three never invalidate each other's builds (the network proxy is a debug build too). The app then waits until the engine answers its health check before it signs in: up to 120 s in a debug build and 30 s in a release build, and the sign-in screen names the cause with the engine's last output lines if it does not start. Release installers get their sidecars from `.github/workflows/desktop.yml` instead. On Linux the release ships no sidecars: the `ellmgate-desktop` deb depends on the `ellmgate` package carrying the engine, TUI and network proxy (built for glibc 2.28 in an AlmaLinux 8 container), and the Desktop finds the engine beside `/usr/bin/ellmgate`. The `linux-desktop` job builds the only Linux Desktop package, the Debian and Ubuntu deb, on Ubuntu 22.04 (glibc 2.35). There is no Desktop for RHEL: RHEL 8, 9 and 10 get the headless `ellmgate` rpm (engine, TUI and network proxy) ([Desktop installation](../webdocs/src/content/docs/desktop/installation.mdx#system-requirements)).

The shell needs the Rust toolchain and the system libraries Tauri lists for each platform in its [prerequisites guide](https://v2.tauri.app/start/prerequisites/).

## Installer appearance

Every installer shows the same brand, drawn from the masters in `packages/admin-console/branding/` and `assets/brand/` by `scripts/generate-installer-assets.ts` (sharp renders the SVGs; layouts in `scripts/installer/render.ts`, paths and sizes in `scripts/installer/assets.ts`). Run `bun run generate:installer-assets` after a brand master or `licence.md` changes and commit what it writes:

| File                                                               | Size                 | Shown                                                                                                                |
| ------------------------------------------------------------------ | -------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/installer/wix-banner.bmp`                               | 493x58, 8-bit        | Top of every inner MSI page: white, with the app icon on the right, so the black page title stays readable           |
| `src-tauri/installer/wix-dialog.bmp`                               | 493x312, 8-bit       | MSI welcome and finish pages: the mark, wordmark and VINDCOM logo on a 164 px Deep Navy panel, white behind the text |
| `src-tauri/installer/licence.txt`                                  | text                 | MSI licence page and macOS pkg licence pane                                                                          |
| `../../packaging/macos/resources/background{,-darkAqua}{,@2x}.png` | 620x418 and 1240x836 | macOS pkg window background, full logo bottom left, light and dark                                                   |
| `../../packaging/linux/icons/{16x16,48x48}.png`                    | 16 and 48 px         | Linux hicolor sizes the Tauri icon set lacks                                                                         |

`tauri.conf.json` sets `bundle.windows.wix.bannerPath` and `dialogImagePath`, `bundle.licenseFile`, `bundle.homepage` (Windows Installer fills **Installed apps** support links from it) and `bundle.copyright` (also the `LegalCopyright` of `Ellmgate.exe` and `NSHumanReadableCopyright` on macOS) for both the development and the release MSI. The copyright repeats the copyright line of `licence.md`, with its years, and `test/installer-assets.test.ts` fails when they differ, so the year range changes in one place. The licence is plain ASCII text with one paragraph per line, not RTF: the Tauri 2 bundler only takes a licence as RTF when the whole file name is `.rtf` (it compares path components), and otherwise wraps the text in RTF without escaping it, so `scripts/installer/licence-text.ts` strips the Markdown, maps typography to ASCII and refuses backslashes and braces. The same test fails when `licence.txt` no longer matches `licence.md`. The bitmaps are 8-bit with at most 256 colours to keep them small. `test/installer-assets.test.ts` and `packaging/tools/msi.test.ts` pin the sizes and colours.

## Source map

- `src/launch.tsx` is the page entry loaded by `index.html`: it installs the HTTPS transport, zoom shortcuts and the macOS menu, listens for deep links, and mounts `src/shell/desktop-root.tsx`.
- `src/l10n/` holds the desktop strings. `messages/<locale>.ts` has one file per locale, `locales.ts` matches system language tags and saved preferences, and `catalog.ts` lays the desktop strings over the app strings for each locale.
- `src/enterprise-auth.tsx` is the sign-in gate: OIDC PKCE with discovery and a loopback callback, heartbeat, configuration sync and licence enforcement. `src/enterprise-config.ts`, `src/enterprise-tokens.ts`, `src/enterprise-sidecar.ts`, `src/enterprise-audit.ts` and `src/enterprise-sign-in-screen.tsx` resolve its configuration, keep tokens in the credential store, hand the bearer to the engine, send typed audit events and draw the screens shown before sign-in.
- `src/enrollment/` is device enrolment through the engine; `src/host/` adapts the app's `Host` contract to Tauri (dialogs, storage, notifications, staged updates).
- `src/bindings.ts` is generated by tauri-specta from the Rust commands; do not edit it by hand. Regenerate it with `ELLMGATE_WRITE_TAURI_BINDINGS=1 cargo test --lib generated_bindings` in `src-tauri`; the same test fails when the checked-in file differs from a fresh export.
- `src-tauri/src/lib.rs` is the Rust entry point: credential storage, sign-in, audit logging, file access and sidecar management.

What the desktop client covers, as the TUI does: OIDC PKCE sign-in in Rust, OS credential storage (DPAPI, Keychain, Secret Service), configuration delivery through the engine, heartbeat usage reporting with licence enforcement, idle and absolute session timeouts, audit events (sign-in outcomes and local security checks, queued until the engine is up and recorded in the admin console audit trail), HMAC-SHA256 configuration integrity and AES-256-GCM encryption of API keys at rest.

## Sign-in gate behaviour

- **Where sign-in runs.** The webview never talks to the identity provider or the admin console and never holds a token. It calls the Rust commands in `src-tauri/src/sign_in/` (`sign_in_method`, `sign_in`, `sign_out`, `sign_in_state`, `resume_sign_in`, `refresh_sign_in`) and receives `SignInState` (`signedIn`, `expiresAt`, `subject`, `email`, `displayName`, read from the ID token; the engine gets the access token through `desktop_oidc::bearer_for`) or a typed `SignInFailure` code, which `src/enterprise-provision.ts` turns into a fixed message.
- **Sign-in method.** Rust asks the engine for its verified sign-in settings (`GET /api/v1/sign-in/settings`); the engine checked the console's signed document against the config-signing key pinned at enrolment. Rust discovers from the HTTPS issuer and uses the `desktop` client id; for Google Workspace it exchanges the ID token at the console for a console access token after every sign-in and refresh (`src-tauri/src/sign_in/`). No environment variable changes the settings.
- **Interactive sign-in.** Authorization code + PKCE with a nonce in the system browser, answered by a loopback listener on `127.0.0.1:19284-19286` (`src-tauri/src/oauth_loopback.rs`). There is no embedded sign-in window and no `/auth/callback` page. Re-authentication runs the same flow inline with `prompt: "fresh"` after the engine asked for it.
- **Tokens and refresh.** Rust keeps the tokens in the OS keystore (`Ellmgate/OidcTokens`), hands the bearer to the engine (`PUT /api/v1/sign-in`), and refreshes five minutes before the earlier of the token and ID-token expiry (`src-tauri/src/sign_in/refresh.rs`). A definitive refusal or three failed attempts signs the engine out and emits `sign-in-ended`, which shows the re-auth overlay. The plugin-http scope allows only the loopback engine.
- **Sign-out.** `sign_out` calls the engine's `DELETE /api/v1/sign-in`, which tells the console the device has left, and deletes the stored tokens.
- **Events.** Enterprise listeners (license enforcement from the heartbeat response, mirroring the TUI's license checker, and the audit bridge forwarding sidecar permission and security events) are registered in `onMount` so they cannot be registered twice, and removed on cleanup. A config warning dismisses itself after 15 seconds.
- **Audit and debug logging.** `auditEvent` (`src/enterprise-audit.ts`) enriches each event with actor context set after bootstrap. `src/enterprise-auth-debug.ts` is a file-based debug logger for the auth bootstrap: it sends timestamped lines through the `write_debug_log` Tauri command, which appends them to `enterprise-auth.log` in `<root>/logs`, the per-user folder (`src-tauri/src/debug_log.rs`); the Desktop operational log `ellmgate-desktop.log.<date>` does not carry sign-in records, batches writes to avoid IPC overhead on hot paths, uses lowercase levels (`debug`, `info`, `warn`, `error`) and records `debug` lines only in development builds, mirrors each line to the matching console method for dev tools when debugging is on (`globalThis.__ELLMGATE_DEBUG__` or `localStorage["ellmgate:debug"] === "1"`), and `flushDebugLog` flushes pending lines before process-critical points.

## Opening files from the chat

File paths in model output are untrusted. The Desktop app opens a linked path only through the `open_workspace_path` command (`src-tauri/src/open_workspace_path.rs`), and only after the user confirms. The command canonicalises the path and refuses anything outside the current workspace, the workspace root itself, network (UNC) and device paths, and missing files. The opener capability is narrowed accordingly; the app no longer opens arbitrary paths under the home directory or the file system root.

## Opening files from the chat

File paths in model output are untrusted. The Desktop app opens a linked path only through the `open_workspace_path` command (`src-tauri/src/open_workspace_path.rs`), and only after the user confirms. The command canonicalises the path and refuses anything outside the current workspace, the workspace root itself, network (UNC) and device paths, and missing files. The opener capability is narrowed accordingly; the app no longer opens arbitrary paths under the home directory or the file system root.
