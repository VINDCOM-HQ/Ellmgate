<p align="center">
  <img src="images/icon.png" alt="Ellmgate" width="128" />
</p>

<p align="center">
  <sub>by</sub><br/>
  <img src="images/vindcom.png" alt="VINDCOM" width="120" />
</p>

# Ellmgate VS Code Extension

Visual Studio Code extension (engine `^1.94.0`, entry `./dist/extension.js`) that brings [Ellmgate](https://ellmgate.ai) into the editor. It starts the Rust Ellmgate engine as a sidecar and talks to it from a webview **Chat** view in its own activity bar container, adds an **MCP Servers** view, and can also open the Rust terminal client attached to the same engine. Sign-in, licence checks, session timeouts and audit logging come from the managed deployment the device is enrolled with.

## Prerequisites

The Ellmgate package from your administrator. A release VSIX bundles no engine, netproxy or terminal client (`vscode:prepublish` no longer runs `bun run bundle-engine`, and `.vscodeignore` excludes `bin/**`), because the extension folder is writable by the user on every OS. On macOS the keychain helper also comes from the package: a release build accepts only the root-owned helper that the Ellmgate package installs at `/Library/Application Support/ellmgate/bin/ellmgate-keychain-helper` (a root-only `0755` folder chain; `MACOS_PACKAGE_HELPER_PATH` in `packages/platform-core/src/security/keychain-helper-client.ts`), and without it the extension reports "Install the Ellmgate package from your administrator". A release install (VS Code `ExtensionMode.Production`) runs only the engine and terminal client the Ellmgate package installs: `/Library/Application Support/ellmgate/bin/` on macOS, `C:\Program Files\Ellmgate\` (the folder the MSI detects as `ELLMGATE_CLI`, found with the Program Files known folder) on Windows, and `/usr/bin/` (the deb and rpm `ELLMGATE_CLI` default) on Linux. Before each launch `ReleaseExecutable.trustedPath()` (`packages/platform-core/src/security/release-executable.ts`, the TypeScript port of `release_executable::verify_release_executable`) checks that every folder from the root down and the file itself are administrator-controlled (root-owned and not group- or other-writable with no writable ACL on macOS and Linux, with the Linux user-namespace check; owned by SYSTEM, Administrators or TrustedInstaller with no non-administrator write right, no reparse point and a local fixed volume on Windows, read through `WindowsExecutableProbe` and `WindowsSddl`), and on macOS that the file is signed by release team `5KNVDF7A39`. A missing or untrusted binary stops the launch with "Install the Ellmgate package from your administrator." The engine runs its helpers from its own folder (`HELPER_NAME` in `packages/ellmgate-engine/crates/ellmgate-engine/src/sandbox/netproxy.rs` and `sandbox/windows.rs`), so before a release launch `ReleaseExecutable.trustedLaunchPath()` also verifies `ellmgate-netproxy` beside the engine, plus `ellmgate-sandbox.exe` on Windows, with the same checks; a missing or untrusted helper stops the launch with the same install message. Development builds keep `bin/` (`bun run dev` or `bun run bundle-engine` fills it), the settings and `PATH`. A development build waits up to 120 s for its engine to answer its health check (20 s in a release build) and, if the engine stops or never answers, reports the cause with the engine's last output lines (`src/panel/engine-start.ts`).

### Release builds versus development builds

Every install is a managed device, so a release build takes nothing from the environment, workspace settings or per-user state. The mode is fixed when the extension is bundled: the production bundle defines `ELLMGATE_RELEASE_BUILD=true`, which removes every development branch, so even `code --extensionDevelopmentPath=<installed extension>` stays in release mode. Only a development bundle uses `context.extensionMode`, and `NODE_ENV` is never consulted:

| Input                                              | Release build (`ExtensionMode.Production`)                                                                                                                                                                                                                                                                                                                                                                       | Development build (Extension Development Host or test runs) |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `ellmgate.cliPath`, `ellmgate.tuiPath`             | Ignored; only the package-installed, verified engine and terminal client run                                                                                                                                                                                                                                                                                                                                     | Used; otherwise bundled, then `PATH`                        |
| `ellmgate.devServerUrl`, `ELLMGATE_DEV_SERVER_URL` | Ignored                                                                                                                                                                                                                                                                                                                                                                                                          | Attach to a running engine                                  |
| `ELLMGATE_ADMIN_CONSOLE_URL`, `ELLMGATE_SSO_*`     | Ignored (the env config reader was removed)                                                                                                                                                                                                                                                                                                                                                                      | Ignored                                                     |
| Admin Console                                      | Only the console the engine is enrolled with, and only over HTTPS (`AuthMode.isSecureUrl(url, false)`); loopback HTTP is refused too                                                                                                                                                                                                                                                                             | Loopback HTTP allowed                                       |
| Engine socket folder (macOS, Linux)                | A `mkdtemp` `0700` folder inside the OS per-user folder (`/run/user/<uid>` on Linux, `getconf DARWIN_USER_TEMP_DIR` on macOS) when it is a private folder the user owns, otherwise `/tmp`; `XDG_RUNTIME_DIR` is ignored (`userRuntimeFolder()` in `packages/platform-core/src/security/user-runtime-folder.ts`)                                                                                                  | `XDG_RUNTIME_DIR`, then `/tmp`                              |
| Sign-in flow                                       | The machine-scoped `ellmgate.signInFlow` setting only; `ELLMGATE_SSO_FLOW` is ignored                                                                                                                                                                                                                                                                                                                            | Setting, then `ELLMGATE_SSO_FLOW`                           |
| Engine sidecar environment                         | Cleared, then an allowlist of system variables (`PATH`, `PATHEXT`, `SystemRoot`, `WINDIR`, `COMSPEC`, `TEMP`/`TMP`/`TMPDIR`, `HOME`/`USERPROFILE`, `LOCALAPPDATA`/`APPDATA`, `ProgramData`/`ProgramFiles`, `USER`/`USERNAME`/`LOGNAME`, `SHELL`, `TERM`, `LANG`/`LC_*`, `TZ`) plus the variables the extension sets itself; no inherited `ELLMGATE_*` variable reaches the engine (`ReleasePolicy.sidecarEnv()`) | Whole environment inherited                                 |

The four launch settings are `"scope": "machine"`, so a workspace `.vscode/settings.json` cannot set them even in a development build. The sidecar allowlist holds what the engine needs: it uses `PATH`, `SystemRoot` and `COMSPEC` to find trusted programs and shells, and its shell tool's commands need the home, temp and locale variables.

## Features

Default shortcuts (everything else runs from the Command Palette under `Ellmgate:`):

| Windows and Linux | macOS       | Command                                                   | When                |
| ----------------- | ----------- | --------------------------------------------------------- | ------------------- |
| `Ctrl+Esc`        | `Cmd+Esc`   | **Focus Chat** (`ellmgate.focusPanel`)                    | Anywhere            |
| `Ctrl+Alt+K`      | `Cmd+Alt+K` | **Add Selection to Chat** (`ellmgate.addSelectionToChat`) | An editor has focus |

- **Chat view** (`ellmgate.chatView`): prompts, streamed replies with tool calls inline, context pills for added files and line ranges, an agent picker, and a session switcher. A new chat opens on a centred start screen with the prompt box under it; once a conversation starts the prompt box docks at the bottom. Errors and notices appear as dismissable toasts over the transcript, while an inactive licence or an unavailable agent stays as a callout above it. A session that cannot be opened (`session_load_failed`) shows a card with **New chat** and **Try again** instead of the transcript (`src/webview/start-view.tsx`). Scrolling up stops the transcript following new output until you scroll back down or press **Jump to latest** (`src/webview/scroll-follow.ts`). The look follows the [Design Guide](https://docs.ellmgate.ai). **Open Chat in Editor** (`ellmgate.openInEditor`) shows the same chat as an editor tab; **New Session** (`ellmgate.newSession`) starts a fresh one.
- **Attachments**: the paperclip button in the chat view opens a file picker, files dropped on the prompt box are attached (hold Shift while dropping, the editor's rule for webviews; files from the Explorer arrive as a URI list the extension reads), and **Attach Current File to Chat** (`ellmgate.attachCurrentFile`) and **Attach Selection to Chat** (`ellmgate.attachSelection`, named like `main-lines-10-20.rs`) attach editor text; both are on the editor context menu. Images (PNG, JPEG, GIF, WebP), PDFs and text files are accepted; each shows as a pill with its size and can be removed before sending. The extension checks the engine's own ceilings before anything is sent (10 files, 10 MB per file, 30 MB in total, 2 MB of text, `src/panel/attachment-rules.ts`) and shows the same refusal text the engine uses; the prompt goes to `startTurn` with one `attachment` block per file (`mediaType`, `fileName` and a `data:` URL), the blocks Desktop sends. A refusal from the gateway's attachment policy, the model's accepted inputs or the Enterprise scanner arrives as the turn error `attachment_refused` and shows its message. Files attached on earlier turns stay in the conversation within the limits; when some are left out the panel shows the `session.attachments.omitted` notice. A prompt with attachments is never run as a slash command.
- **Editor actions**: **Explain Selection** (`ellmgate.explain`) and **Fix Selection** (`ellmgate.fix`, which also sends the editor's problems for those lines) from the editor context menu.
- **Approvals**: an `approval.requested` event for a proposed edit opens a diff titled `Ellmgate proposes: <file>` (from `listSessionChanges`, only for a path the approval names, so a Word, Excel, PowerPoint or PDF edit shows no unrelated text diff; `diffForApproval` in `src/panel/permission-choice.ts`) with **Approve**, **Allow for This Session** and **Reject**; other requests use the same choices in a notification that names the command for a shell request. **Allow for This Session** is offered only when the approval carries `allowForSession: true`, and the notification then ends with "Allow for This Session covers only this exact command." (or request); otherwise only **Approve** and **Reject** are offered, with no other message (`approvalChoices`, `approvalMessage` in `src/panel/permission-choice.ts`). They send `decideApproval` with `allow_once`, `allow_always` (this exact command for this session only) or `deny`. If an older engine still refuses `allow_always` with `allow_always_not_permitted`, the same notification is shown again without the session choice and with no message, and the person's second answer is sent (`src/panel/approval-decision.ts`).
- **Organisation policy** (`src/panel/policy-center.ts`, `src/webview/policy-view.tsx`): a reply that finished `policy_blocked` or `policy_block_limit` shows a calm notice naming only the kind of action from the reply's `refusalClass`; a session hold that needs acknowledging (`policyHold.acknowledgementRequired`, from `getSession`, the `session.policy_blocked` event or a `409 policy_hold`) replaces the composer with **Retry** (acknowledge, then send the last message again) and **Continue without it** (acknowledge only, `acknowledgePolicyHold`); the session's background processes (`listBackgroundProcesses`, refreshed when a turn ends, the policy stops it, a tool call finishes or the stream resyncs) are listed above the composer with an inline confirmed **Stop** (`stopBackgroundProcess`); and `engine_update_required` from provisioning or a turn replaces the composer with "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.", with no retry.
- **Questions and mode switches**: a `question.requested` event opens a quick pick titled **Ellmgate asks** (`src/panel/question-prompt.ts`, logic in `question-choice.ts`); Esc dismisses it (`dismissQuestion`), otherwise the answers go to `answerQuestion`. Questions are answered one at a time. A succeeded `plan_enter`, `spec_enter` or `harness_enter` tool call moves the agent picker to that agent, and the matching `*_exit` back to the console's default agent (`src/webview/store.ts`).
- **Agent picker**: the primary agents from `listAgentProfiles`, with the agent the admin console sets as default for VS Code (`isDefault`) first and selected.
- **Shell passthrough**: a chat message that starts with `!` runs as a command in the engine's sandbox (`!npm test`) instead of going to the agent, through `runShellCommand` with the selected agent, the same path the TUI and Desktop use.
- **TUI terminal**: **Open TUI in Terminal** (`ellmgate.openTerminal`) opens `ellmgate-tui` beside the editor, attached to the chat view's engine, or focuses the one already open; **Open TUI in New Terminal** (`ellmgate.openNewTerminal`) always opens another. **Insert At-Mention (Terminal)** (`ellmgate.addFilepathToTerminal`) types `@path#L37-42` for the active file into that terminal's prompt by sending an `append_prompt` client command for the terminal client (`sendClientCommand`). None of these has a default shortcut. While the TUI terminal has focus (context key `ellmgate.tuiTerminalFocused`), the keys VS Code would otherwise take are forwarded to it: `Ctrl+P` (palette), `Shift+Enter` (newline, sent as CSI-u `ESC [13;2u`) and `Ctrl+J` (newline). `/` reaches every TUI command as well.
- **MCP Servers view** (`ellmgate.mcpView`): the servers and tools your administrator assigned, with **Refresh**, **Authorise** and **Revoke My Sign-In** per server. Which servers are offered is decided by the admin console; there is no per-device withhold or offer.
- **Share Session** (`ellmgate.shareSession`): previews the open session (counts and redactions), then takes a purpose, an audience (people, roles or departments, who can view it) and an expiry within your administrator's limits, and seals a snapshot in the admin console. It ends by showing the export id and expiry.
- Recipients read a shared session in the admin console; a shared session cannot be imported into the extension as a new session.
- Share Session follows the `sessionExports` policy from the engine (`getSessionExportPolicy`). The context key `ellmgate.sessionExportsEnabled` shows or hides the Chat view menu entry; running the command while exports are off shows "Session exports are disabled by your administrator". See [Features Overview](../../packages/webdocs/src/content/docs/vscode/features-overview.mdx#sharing-a-session).
- **Enrolment**: **Enrolment Status** (`ellmgate.enrollment.status`) only. Enrolling and unenrolling this device need administrator rights and are done by an IT administrator, so the extension offers neither; the engine refuses both for a caller without administrator rights (`elevation_required`, `unenroll_forbidden`). A `vscode://vindcom.ellmgate/enroll` link is refused without contacting the engine, with "Enrolment needs administrator rights. Ask your IT administrator to enrol this device."
- **Sign In** (`ellmgate.signIn`) and **Sign Out** (`ellmgate.signOut`): sign in without the chat webview, from the Command Palette, the chat view's **...** menu or the **Ellmgate: Sign in** status bar item (`src/panel/sign-in-status.ts`, shown only while sign-in is waiting). For a Community local console, Sign In asks for the email and password in VS Code input boxes (the password box hides what is typed), validates them with the chat's own `SignInEmail` and `SignInSecret` schemas, walks a forced password change, and sends them through the same `PasswordSignIn` call as the chat form (`src/panel/command-sign-in.ts`); nothing it reads is logged. For an Enterprise identity provider it starts the same loopback PKCE or device-code flow as **Continue in browser**. A local console never gets a browser hand-off: a stale `signIn` message from the webview sends the password form back instead. Sign Out signs the engine out, deletes the stored tokens, clears the chat and closes the extension's TUI terminals.
- **Slash commands**: a prompt that starts with `/name` is matched, without case, against the engine's `listSlashCommands` catalog, so managed console commands (`source: "command"`), declarative plugin commands (`source: "plugin"`) and the engine's other listed commands run through `runSlashCommand`, as in the TUI and Desktop (`engineCommandFrom` in `src/panel/agent-wire.ts`, `submitPrompt` in `src/panel/agent-bridge.ts`, test `runs a managed console command through runSlashCommand like the TUI and Desktop`). A slash name the engine does not list is sent as an ordinary prompt.

### Engine API

The extension talks only to the engine's `/api/v1` API (`packages/sdk/openapi.v1.json`); there is no fallback to an older route, id or event name. Every request carries `x-ellmgate-client: vscode/<extension version>; api=1; rev=1` and, for workspace routes, the percent-encoded workspace folder in `x-ellmgate-workspace` (`src/panel/engine-v1.ts`, which builds the header with the SDK's `clientHeaderValue` from `@ellmgate-ai/sdk/handshake`). Startup waits for `getSystemVersion`: a `409 client_api_unsupported` stops with "Update the Ellmgate extension", and `409 engine_update_required`, a `404` or another API version stop with "Update Ellmgate on this device" (`src/panel/engine-probe.ts`). Refusals are read from the single v1 error envelope (`error.code`, `error.message`, `error.status`). Every engine reply and event frame is validated with the Zod validators generated from the OpenAPI contract (`@ellmgate-ai/sdk/engine-zod`, `packages/sdk/js/src/generated/zod.gen.ts`): session, agent, slash command, change and message lists, the created session, `getSystemVersion`, the session export replies, and `zEventFrame` for every `/api/v1/events` frame, so a frame whose data does not match its event is dropped (`src/panel/agent-wire.ts`, `engine-probe.ts`, `engine-events.ts`, `permission-choice.ts`, `question-choice.ts`, `src/enterprise/engine-status.ts`, `src/session-export/client.ts`). The extension has no hand-written copy of an engine schema. Messages between the extension host and the chat webview are validated in both directions with one Zod module, `src/panel/protocol.ts`: the host parses `WebviewToHostMessage` and the webview parses `HostToWebviewMessage` (`parseHostMessage` in `src/webview/app.tsx`) and ignores anything else. The chat view reads `listMessages`, sorts messages and their blocks by `order`, and applies `message.changed`, `message.block.changed`, `message.block.deleted`, `message.deleted`, `session.turn.finished` and `session.turn.failed` from `streamWorkspaceEvents` for the open session only (`src/webview/store.ts`, `transcript-map.ts`). A session open in another interface refreshes when it is opened here again. The extension contributes no JSON schema for engine configuration; settings come from the admin console only.

The extension writes its start-up steps and its sign-in and token messages to the **Ellmgate** log output channel (`vscode.window.createOutputChannel(..., { log: true })`, bound in `activate` through `src/enterprise/extension-log.ts`), so VS Code's **Developer: Set Log Level** controls what appears. It logs activation, the engine starting and becoming ready, the engine's start failure in full (the extension's own text from `src/panel/engine-start.ts` with the engine's last output lines, as the TUI shows them), the sign-in settings refusal code and enrolment state (`StartupGuidance.logLine` in `src/panel/startup-guidance.ts`), and an engine that stopped and could not be restarted. Any other failure is logged by error class name only (`errorName` in `src/panel/boot.ts`), never its message or a token. The engine writes its own daily log files; a development build points them at the extension's VS Code log folder (see [Start-up](#start-up)).

### Start-up

`activate()` (`src/extension.ts`) registers the chat view, the MCP view and every command, and returns without waiting for the engine. VS Code shows a webview view only after `activate()` returns, so an extension that waits for the engine during activation leaves the chat view blank until the engine answers or gives up. The engine start and the sign-in settings run afterwards in `createBoot` (`src/panel/boot.ts`), one run at a time:

1. `PanelController.beginBoot` puts every open chat view on the **Starting Ellmgate** screen (`boot.progress` with `starting_engine`, then `reading_settings`; `src/webview/boot-view.tsx`).
2. `gate.initialize` (`src/enterprise/gate.ts`) asks the engine for the sign-in settings (`EngineSignInSettings`, 30 s timeout) and returns a `GateOutcome`: `signed_in` with the state, `sign_in_required`, or `unconfigured` with the engine's refusal code (`enrolled_device_required`, `console_unavailable`, `engine_unreachable` and the rest) or `settings_refused` when the extension refuses the settings it was given.
3. A signed-in state is adopted before the gate settles. For `unconfigured`, `startupProblem` (`src/panel/startup-problem.ts`) prefers the engine's own start failure, and for enrolment codes reads the enrolment status (10 s timeout) to name the console, as the TUI does.
4. `markGateSettled` releases the views. Each shows the sign-in screen, the chat, or a startup problem card (`boot.problem`): a title, the steps to take, the engine's reason in a box when the engine could not start, and buttons (`boot.action`): **Try again** (runs the boot again), **Enrolment Status** and **Show Log**. The card never offers to enrol or unenrol: it tells the person to ask their IT administrator. The card text comes from `StartupGuidance.view` and follows the TUI's `startup_guidance.rs` wording, with development steps only in a development build.

Start-up never reveals or focuses the chat view. When sign-in is needed the host only posts `sign_in.required` to any open view and shows the **Ellmgate: Sign in** status bar item; the view is revealed only by an explicit action (**Focus Chat**, **New Session**, **Open Chat in Editor**, the attach, add, **Explain** and **Fix** commands, opening a session, or **Re-authenticate** on the session-expired notification). VS Code itself reopens whichever sidebar view was open when it closed. **New Session** while signed out offers **Sign In** instead of starting the engine (test `src/panel/panel-boot.test.ts`).

A chat view that never posts `webviewReady` within 20 seconds while visible is reported once by `WebviewWatchdog` (`src/panel/webview-watchdog.ts`): a warning line in the Ellmgate log and a notification (`src/panel/webview-stall.ts`) with **Sign In** (while sign-in is waiting), **Reload Window** and **How to Fix**, which opens the troubleshooting section on VS Code's Service Worker cache. This catches a webview that VS Code could not start, for example `Could not register service worker: InvalidStateError`, before any extension code runs in it. Connection changes (`connection.status.changed`) no longer clear the sign-in form in the webview store, so an engine restart while signed out keeps the form on screen.

Commands that need the engine (the chat actions, **Explain** and **Fix**, sessions, session export and opening the TUI) wait for the gate to settle first (`PanelController.gateSettled`, and the `ready` argument of `licenceGuard` in `src/tui/licence-guard.ts`), so a command that activates the extension still sees the signed-in state. The MCP view shows `Waiting for the Ellmgate engine to start` while the boot runs and `Sign in to Ellmgate to see MCP servers` while sign-in is needed (`waitingInventory` and `signedOutInventory` in `src/mcp/inventory.ts`); `MCP status unknown · the engine has not answered` now means the engine really is not answering.

The engine works in the first workspace folder. With no folder open it works in an empty `no-folder` folder in the extension's global storage, never in VS Code's own install folder or the home folder. A development build sets `ELLMGATE_LOG_DIR` to the extension's VS Code log folder (`context.logUri`, beside `Ellmgate.log`) unless it is already set, so a debug engine's `ellmgate-engine.log` is easy to find and is not written into the workspace or VS Code's install folder as `.logs`.

### Webview protocol

Host and webview exchange messages validated in both directions by one Zod module, `src/panel/protocol.ts`. Host-to-webview kinds follow the event grammar: `panel.initialised`, `connection.status.changed`, `session.list.changed`, `agent.list.changed`, `session.loaded`, `session.reset`, `engine.event.received`, `context.added`, `attachments.added`, `attachments.refused` (the refusal text), `license.changed`, `sign_in.required` (with `method` `password` or `browser`), `sign_in.started`, `sign_in.step`, `sign_in.completed`, `sign_in.failed`, `panel.operation.failed`, `boot.progress` (the start-up stage) and `boot.problem` (the startup problem card: title, steps, optional engine reason and closed `BootAction` buttons, clamped to `BOOT_PROBLEM_LIMITS`). The webview sends `submitPrompt` with its `attachments` (at most 10, each a `data:` URL that must carry its declared media type), `pickAttachments` (the attach button) and `attachUris` (files dropped from the Explorer), `signIn` (browser sign-in), `signIn.password` (email and password), `signIn.newPassword` (a forced password change) and `boot.action` (one of `retry`, `enrol`, `enrolmentStatus`, `unenrol` and `showLog`, each mapped to a fixed command or hook in `PanelController.runBootAction`); the host validates the email and password lengths and refuses a null byte, and keeps the server's `auth_session` itself. `sign_in.step` says which form to show and carries a closed `SignInNotice` code (`invalid_credentials`, `rate_limited` with its seconds, `password_change_required`, `invalid_new_password` with the server's password rule, and the rest), never other server text. Failures carry a closed snake_case `code`, never free text: `PanelFailureCode` (`not_configured`, `license_inactive`, `session_expired`, `session_load_failed`, `agent_start_failed`, `request_failed`), `SignInFailureCode` (`sign_in_incomplete`) and, on `connection.status.changed`, `ConnectionReasonCode` (`agent_start_failed`, `agent_restart_failed`, `event_stream_interrupted`, `session_expired`). The webview shows fixed text for each code (`src/webview/panel-failure-text.ts`). A `session_load_failed` failure also carries the `sessionId` that could not be loaded: when it is another session, or the open one has no messages yet, the transcript is replaced by the failure card, whose **Try again** reloads that id and under which sending is disabled; a failed reload of the session already on screen (after a reconnect or dropped events) keeps the transcript and shows a toast instead (`src/webview/store.ts`).

## Architecture

```
sdks/vscode/src/
├── extension.ts      Activation: views, commands, enrolment link handler, engine start
├── panel/            Engine sidecar, Chat view provider, webview protocol, diffs and approvals
├── webview/          The Chat view UI (Preact): header, start screen, messages, prompt box, toasts, sign-in card
├── tui/              Open TUI in Terminal, at-mentions, licence guard for terminals
├── mcp/              MCP Servers tree, authorise and revoke
├── session-export/   Share Session
└── enterprise/       Sign-in (loopback PKCE, device code, Community password), enrolment,
                      release policy, status bar, timeouts, notifications, audit bridge
```

### Terminal client

The terminal process is the Rust `ellmgate-tui`, started directly with `shellPath`/`shellArgs` (no shell, nothing typed into it) and attached to the chat panel's own engine, so a window runs one engine:

```mermaid
sequenceDiagram
    participant Ext as VS Code Extension
    participant Engine as Panel ellmgate-engine
    participant TUI as ellmgate-tui (terminal)

    Ext->>Engine: spawn, sign in (bearer in memory)
    Ext->>TUI: createTerminal(ellmgate-tui, attach target --dir workspace)
    TUI->>Engine: unix socket (macOS/Linux) or Basic-auth TCP (Windows)
    Ext->>Engine: POST /api/v1/client-commands append_prompt (x-ellmgate-workspace)
    Engine-->>TUI: client.command.requested
```

**Launch arguments and environment** (`resolveTerminalLaunch()` in `src/enterprise/launch-gate.ts`):

- `attach unix:<socketPath> --dir <workspace>` on macOS/Linux, `attach <baseUrl> --dir <workspace>` on Windows or with `ellmgate.devServerUrl` (development builds only)
- `--password-file <path>` — TCP only (Windows, or a development `devServerUrl` with a password): the per-launch engine password in a private file the TUI deletes after reading. The folder is a `0700` `mkdtemp` folder in the OS per-user folder on macOS and Linux, or `<LocalAppData>\Ellmgate\terminal-handoff\<random>` with a protected access list for only the user and SYSTEM on Windows. The extension deletes the file and folder if the terminal cannot start and when it closes. The password is never in arguments or the environment, and `ELLMGATE_API_USER` is not set
- `ELLMGATE_CALLER=vscode` — Caller identification
- `ELLMGATE_ADMIN_CONSOLE_URL` — Admin console URL when a deployment is resolved

### Enterprise Gate (7-Phase Initialization)

The gate runs after activation, in the background (see [Start-up](#start-up)). Nothing that needs a signed-in engine runs until it settles: the chat shows **Starting Ellmgate** and then the sign-in screen, the chat or a startup problem card, and the chat actions and TUI commands wait for it. Neither the chat nor a TUI terminal starts until auth and config succeed.

```mermaid
flowchart LR
    P1["1 - Config Resolution<br/><sub>engine enrolment (release) / setting → enrolment (dev)</sub>"]
    P2[2 - Token Resolution<br/><sub>SecretStorage → refresh → sign-in</sub>]
    P3[3 - Config Gate<br/><sub>fresh → bootstrap 15s → stale</sub>]
    P4[4 - CEK Loading]
    P5[5 - Hostname Resolution]
    P6[6 - Engine Handshake]
    P7[7 - Background Services<br/><sub>SSE + Poller + Heartbeat + Refresh</sub>]

    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7

    classDef admin fill:#4f46e5,stroke:#3730a3,color:#fff
    class P1,P2,P3,P4,P5,P6,P7 admin
```

| Phase                  | Purpose                                                                                                                                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Config Resolution   | The engine's verified sign-in settings (`GET /api/v1/sign-in/settings`), signed by the console it is enrolled with; HTTPS required in a release build. No setting or env var changes them                                                                                               |
| 2. Token Resolution    | SecretStorage -> silent refresh -> the chat panel's sign-in card: Continue in browser (loopback PKCE with device-code fallback, `ellmgate.signInFlow`) at an Enterprise identity provider, or an email and password form on a Community console (no browser). No VS Code consent prompt |
| 3. Config Gate         | Fresh cache -> blocking bootstrap (15s timeout) -> stale fallback                                                                                                                                                                                                                       |
| 4. CEK Loading         | Load Credential Encryption Key for secret decryption                                                                                                                                                                                                                                    |
| 5. Hostname Resolution | OS hostname + optional encryption                                                                                                                                                                                                                                                       |
| 6. Engine Handshake    | `getSystemVersion` with the `x-ellmgate-client` header; an incompatible engine stops the start with an update message. Every device is console-managed, so there is no lockdown state to read                                                                                           |
| 7. Background Services | Token refresh; the engine provisions, polls and heartbeats                                                                                                                                                                                                                              |

### Enterprise Features

| Feature             | Implementation                                                                         |
| ------------------- | -------------------------------------------------------------------------------------- |
| Authentication      | Loopback PKCE with device-code fallback, against your identity provider or the console |
| Credential storage  | VS Code SecretStorage (OS credential manager)                                          |
| Config sync         | SSE stream + ETag polling (60s) + heartbeat (60s)                                      |
| License enforcement | Status bar indicator + blocking notifications                                          |
| Session timeouts    | Idle (DOM activity) + absolute (login time), 30s check interval                        |
| Audit logging       | Sign-in events to the admin console audit trail through the engine (`client-audit.ts`) |
| Usage reporting     | SSE event stream → HeartbeatSender accumulation                                        |
| Status bar          | App name, user info, license status, sync status                                       |
| Notifications       | Config sync failures, license warnings, auth expiry                                    |

### Status Bar Items

| Item     | Icon                                     | Purpose                                                                                       |
| -------- | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| App Name | `$(lock)`                                | Fixed `Ellmgate` name with the tooltip "Managed by your organisation", links to admin console |
| User     | `$(person)`                              | Email + display name                                                                          |
| License  | `$(check)` / `$(warning)` / `$(error)`   | License status with seat info                                                                 |
| Sync     | `$(check)` / `$(sync~spin)` / `$(error)` | Config sync status                                                                            |
| Sign in  | `$(account)`                             | `Ellmgate: Sign in`, shown only while sign-in is waiting; runs **Ellmgate: Sign In**          |

## Security

| Control            | Implementation                                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal attach    | Owner-only `0700` socket directory, or on Windows a per-launch password in a private file the TUI deletes after reading                                                                                                             |
| Release launch     | Package-installed, verified engine and terminal client only, enrolled HTTPS console only, cleared sidecar environment with an allowlist (see [Release builds versus development builds](#release-builds-versus-development-builds)) |
| Bearer token       | Never written to disk or passed to the terminal; engine holds it in memory                                                                                                                                                          |
| Credential storage | VS Code SecretStorage (OS credential manager)                                                                                                                                                                                       |
| SSE buffer         | 1MB limit prevents memory exhaustion                                                                                                                                                                                                |
| Audit sanitisation | Control character stripping, 8192 char limit                                                                                                                                                                                        |
| Symlink protection | Race condition detection in config reads                                                                                                                                                                                            |
| URL validation     | HTTPS enforcement for admin console URLs                                                                                                                                                                                            |

## Development

1. `code sdks/vscode` — Open in VS Code. **Do not open from repo root.**
2. `bun install` — Install dependencies
3. `bun run dev` — Build the debug engine, network proxy and terminal client into `bin/` (`bun run bundle-engine`, through the shared `scripts/dev-sidecars.ts` at the repository root; the first build on a fresh clone takes several minutes), then rebuild `dist/` on every save (`bun run watch`; `bun run watch:types` type-checks alongside it)
4. Press `F5` and pick the VS Code Extension Development debugger — Launch a debug VS Code window with the extension loaded. The repository has no `launch.json`, so `F5` must run from a window opened on `sdks/vscode` (step 1); from the repository root the debugger loads the root folder, which is not an extension. From a shell, `code --extensionDevelopmentPath=<repo>/sdks/vscode <project folder>` does the same.

To test changes: `Cmd+Shift+P` → `Developer: Reload Window`.

### When the chat does not come up in development

- The chat shows **Starting Ellmgate** at once. A freshly built debug engine can take up to 120 s to start the first time; the screen says which step it is on.
- If start-up fails, the card says why. **The Ellmgate engine could not start.** carries the engine's last output lines; `Failed to launch "ellmgate-engine"` means `bin/` has no engine, so run `bun run bundle-engine` (or `bun run dev`). **No admin console is configured for this development build** means the engine is not enrolled: start the admin console (`cd packages/admin-console && bun run dev`), create an enrolment token there, and enrol the device from an administrator shell with `bun run --cwd packages/ellmgate-tui dev -- enroll http://127.0.0.1:5000 --token-stdin`.
- The chat view stays blank and VS Code reports `Could not register service worker: InvalidStateError`: VS Code could not start the webview. After 20 seconds the extension says so in a notification. Reload the window; if it stays blank, close every VS Code window (including any other window on the same profile, such as the one that started the Extension Development Host), delete VS Code's `Service Worker` folder (`%APPDATA%\Code\Service Worker` on Windows) and start again. **Ellmgate: Sign In** works meanwhile.
- **Show Log** opens the **Ellmgate** output channel. The debug engine's own `ellmgate-engine.log` is in the same VS Code log folder (**Developer: Open Extension Logs Folder**, then `vindcom.ellmgate`).

### Build Commands

```bash
bun run build          # Development build (source maps)
bun run build:release  # Release build (minified, ELLMGATE_RELEASE_BUILD=true)
bun run verify         # Type check + lint
bun run check-types    # Type check only
bun run lint           # ESLint
bun run test:unit      # Unit tests (bun test)
bun run test           # Integration tests via vscode-test
```

## Support

For problems or feedback, contact support@vindcom.com.au.
