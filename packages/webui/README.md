# Ellmgate WebUI

Browser UI for Ellmgate chat in a self-hosted deployment. Separate from
the [Starlight docs site](../webdocs) and from the [shared app](../desktop/ui) (which
runs embedded in Desktop/TUI webviews against a local agent).

**Deployment model — gateway-only.** WebUI talks only to the Rust inference
gateway (`packages/gateway`) for chat; Admin Console for models, personas,
RBAC, skills, commands, audit, and policy; the IdP directly for PKCE. There
is no local-agent fallback. `VITE_ELLMGATE_GATEWAY_URL` is required — the
app throws loudly at startup if it's missing.

Enterprise access flow: router mounts public routes (`/login`,
`/auth/callback`) outside the auth gate. Users hitting `/` without a session
are sent to `/login`; **Continue with {provider}** starts browser PKCE →
IdP redirect → callback on `/auth/callback` → tokens in `sessionStorage` →
redirect to `/` → Admin Console bootstrap. The gateway verifies the same
OIDC JWT on every chat request. Prefer ID token as the Bearer (see
`src/utils/enterprise-tokens.ts`). Logout clears tokens + PKCE session
keys, then routes to `/login?reason=logout`.

Community access flow (no identity provider): `/login` shows the WebUI's own
email and password form ([`src/components/community-sign-in-form.tsx`](src/components/community-sign-in-form.tsx)).
[`src/utils/community-sign-in.ts`](src/utils/community-sign-in.ts) discovers the
console issuer (`AppSignIn.discover`, which needs `authorization_challenge_endpoint`
and `token_endpoint` on the issuer's own origin), posts the credentials with a
fresh PKCE challenge to `POST /api/oidc/authorize-challenge` and redeems the
returned code at `POST /api/oidc/token` (`AppSignIn.submit`,
`packages/platform-core/src/auth/app-sign-in.ts`), all with
`credentials: "omit"`. A temporary password moves the form to a new-password
step; its `auth_session` lives only in the component's memory. Messages come
only from `AppSignIn.message`. There is no browser redirect to any console page
and no `/auth/callback` step for Community. Refresh uses the discovered token
endpoint ([`src/utils/community-auth.ts`](src/utils/community-auth.ts)).

Canonical code references:

- Web app gate: [`src/context/enterprise-auth-gate.tsx`](src/context/enterprise-auth-gate.tsx) (the Desktop app has no browser sign-in of its own; it signs in from Rust)
- Desktop (PKCE in WebView): [`packages/desktop/src/enterprise-auth.tsx`](../desktop/src/enterprise-auth.tsx)

## Enterprise access model

**Admin Console is the authority.** Every enterprise client eventually calls **`GET /api/v1/device/bootstrap`** on the Admin Console with an `Authorization: Bearer` JWT. The server validates that JWT using the **same** IdP configuration as in Admin Console’s own `.env` (`OIDC_*` / `ENTRA_*` — see [`packages/admin-console/src/lib/server/auth.ts`](../admin-console/src/lib/server/auth.ts)). It resolves the tenant from token claims and returns user, RBAC, and managed config.

| Client                | How the user signs in to the IdP                     | Where tokens live   |
| --------------------- | ---------------------------------------------------- | ------------------- |
| **WebUI**             | Browser **PKCE** (`/login` → IdP → `/auth/callback`) | `sessionStorage`    |
| **WebUI (Community)** | In-app form → console sign-in API (no redirect)      | In memory           |
| **Desktop**           | **PKCE** in an embedded WebView (Tauri)              | OS credential store |
| **TUI**               | **Loopback PKCE**, with **device code** as fallback  | Local agent cache   |

Same product rules, different transports — WebUI does **not** use the TUI device-code flow.

### OAuth client: one IdP app vs several

Admin Console validates **issuer, JWKS, and audience** for the bearer token. For Enterprise SSO, register the WebUI as its **own single-page app** and set `VITE_ELLMGATE_SSO_CLIENT_ID` to its client ID; enter the same value as **WebUI client ID** on the Admin Console Identity Provider page ([setup](../webdocs/src/content/docs/platform/identity-and-sso.mdx#webui-app-registration)). That is the only way the WebUI stays usable while **Require enrolled device** is on: the gateway exempts that verified client ID, and the console refuses a WebUI client ID shared with the console or an agent client. Its tokens must carry an audience the console and gateway accept (request the agent API scope, or list the WebUI client ID under additional audiences). The WebUI never takes part in device enrolment: it has no engine and no device key, so the console's enrolment dialog (`packages/admin-console/src/lib/components/enrollment/enrollment-instructions.ts`) says it does not enrol, and with **Require enrolled device** on it keeps chat and sessions but not engine tools (`src/utils/device-refusal.ts`).

Typical patterns:

- **Entra, Okta, Auth0, Keycloak**: a single-page app registration with PKCE and no secret; the WebUI calls the provider's token endpoint directly.
- **Google Workspace**: a separate OAuth **Web application** client for the WebUI, with the WebUI callback (`http://localhost:4455/auth/callback` in development) as an authorized redirect URI. Enter its client ID as **WebUI client ID** and its secret as **WebUI client secret** on the Identity Provider page. The WebUI redeems its code and refreshes through the console (`POST /api/oidc/webui/token`, an RFC 6749 form with `grant_type=authorization_code` or `refresh_token`), which uses the WebUI client's own credentials, never the console's. After every sign-in and refresh the WebUI exchanges the Google ID token at the console (`POST /api/oidc/token`, RFC 8693, `client_id` = the WebUI client ID) and uses only the console access token as its bearer (the console routes come from `src/config/enterprise-auth-config.ts`).

**Never** put **client secrets** in `VITE_*` — they are exposed to the browser. PKCE uses the public client id only.

### Models (enterprise)

After sign-in, the header **model** control loads the tenant’s allowed models from the gateway **`GET /api/v1/providers`** (Bearer JWT), which reads them from the Admin Console. The choice is stored in **`localStorage`** per user email (`ellmgate:webui:selected-model:<email>`).

The chat list is sessions only: each chat's menu ([`src/components/session-row.tsx`](./src/components/session-row.tsx)) offers Rename, Export, Share…, Archive, Move to folder and Delete. There are no pins or tags. Clicking away from a title being renamed saves it; **Esc** cancels ([`src/components/session-rename-input.tsx`](./src/components/session-rename-input.tsx)). **Move to folder** lists folders by name in a scroll area capped at eight rows, and **+ New folder…** opens an in-app dialog ([`src/components/new-folder-dialog.tsx`](./src/components/new-folder-dialog.tsx)) that rejects a blank name ([`src/components/session-folder-menu.ts`](./src/components/session-folder-menu.ts)). Stopping a share is done with **Stop sharing** in the share dialog. At start-up the WebUI removes any `ellmgate:webui:pinned:*` keys left in `localStorage` by earlier versions (`removeLegacyPinnedKeys`, [`src/app-helpers.ts`](./src/app-helpers.ts)).

Implementation: [`src/api/gateway-client.ts`](./src/api/gateway-client.ts) (`listModels`), [`src/hooks/use-admin-chat-models.ts`](./src/hooks/use-admin-chat-models.ts), [`src/components/model-picker.tsx`](./src/components/model-picker.tsx).

### Agents / personas (enterprise)

After sign-in, the **Agent** control loads tenant personas from the gateway **`GET /api/v1/personas`** (Bearer JWT). The selected name is sent to the gateway as **`persona_name`** / **`persona_id`** on chat requests.

Implementation: [`src/api/gateway-client.ts`](./src/api/gateway-client.ts), [`src/hooks/use-chat-agents.ts`](./src/hooks/use-chat-agents.ts), [`src/components/agent-picker.tsx`](./src/components/agent-picker.tsx).

### Composer tools

The composer **Tools** menu exposes server-side tools the gateway can execute, such as **web search**. Tool availability follows persona permissions and Admin Console policy. Preferences are sent as **`tool_preferences`** on each chat request so the gateway knows which managed tools to inject when the client omits an explicit `tools` list.

The composer **add menu** (`+`) offers only **Add files or photos** and **Use style** ([`src/components/composer-add-menu.tsx`](./src/components/composer-add-menu.tsx), labels in [`src/components/composer-add-menu-items.ts`](./src/components/composer-add-menu-items.ts)). Skills, MCP servers, plugins and instructions are managed only in the Admin Console, so the WebUI has no control to configure, select, sign in to or revoke them. What the admin assigns is used when the user invokes it in the message:

- **Skills and plugin tools** by `/name` from the slash typeahead ([`src/utils/skill-selection.ts`](./src/utils/skill-selection.ts), [`src/utils/plugin-slash.ts`](./src/utils/plugin-slash.ts)). A plugin tool command attaches only its own plugin ([`src/utils/composer-plugin-names.ts`](./src/utils/composer-plugin-names.ts)).
- **MCP servers** by mentioning a `ready` server's name in the message ([`src/utils/composer-mcp-names.ts`](./src/utils/composer-mcp-names.ts)). With two or more such servers the composer shows a hint naming them.

Selections that earlier builds saved in browser storage (`ellmgate:webui:composer:mcp:*` and `ellmgate:webui:composer:plugins:*`) are no longer read and never change what is sent.

### Enterprise extension slots

The Community WebUI has no Enterprise-only behaviour. `src/entry.tsx` renders at once and holds the extension from `loadWebuiEnterpriseExtension` ([`src/utils/enterprise-loader.ts`](./src/utils/enterprise-loader.ts)) in a Solid signal ([`src/utils/webui-extension-state.ts`](./src/utils/webui-extension-state.ts)), filling the slots whenever the import settles; the loader resolves `null` when `@vindcom/webui-enterprise` is not installed, and a deep link to an extension route shows a loading status until then. With an extension, the WebUI registers its routes behind the same auth gate and renders its sidebar links, a Tools-menu section, a context indicator and its `tool_preferences` entries (Community keys, including `web_search`, always win); with `null`, each slot renders nothing. The extension receives a host built in [`src/context/webui-enterprise-host.ts`](./src/context/webui-enterprise-host.ts) (raw bootstrap config, the authenticated gateway client's `json()`, the selected session, the persona's permissions, the per-user preference scope, navigation) and may import only `@ellmgate-ai/webui/ui-kit` ([`src/ui-kit.ts`](./src/ui-kit.ts)). In the Enterprise Edition, `@vindcom/webui-enterprise` supplies its own composer controls, session memory consent and pages, switched on by its own section under the bootstrap's `config.extensions` (the managed-config contract location, `ManagedConfigSections.Extensions`); see [WebUI seam](https://docs.ellmgate.ai).

### MCP servers

The composer reads **`GET /api/v1/mcp-inventory`**, which is the signed-in user's own view: `servers` they may already call, and `serversPendingAuthorization` for the ones awaiting their personal sign-in. It does not read a tenant registry listing: the gateway's `GET /v1/mcp-servers` carried no per-user state and has been removed. Only a `ready` server is attached, and only when the message mentions it.

The WebUI offers no per-user MCP sign-in and no revocation of a signed-in account. A server that needs the user's own sign-in stays unattached in the WebUI until the user signs in from another client (Desktop, TUI or VS Code), and the user revokes that account there.

Implementation: [`src/api/fetch-mcp-servers.ts`](./src/api/fetch-mcp-servers.ts), [`src/hooks/use-mcp-servers.ts`](./src/hooks/use-mcp-servers.ts). The inventory refetches on mount and whenever the tab becomes visible. There is no timer.

## Admin Console feature compatibility

| Admin Console control                  | WebUI (gateway mode) | Why                                                                                            |
| -------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| OIDC authentication                    | ✅                   | Browser PKCE                                                                                   |
| RBAC on models                         | ✅                   | Enforced server-side                                                                           |
| Persona system prompts                 | ✅                   | Sent via `persona_name` / `persona_id`                                                         |
| **Managed skills**                     | ✅                   | Content resolved server-side, prepended as system messages                                     |
| **Managed commands**                   | ✅                   | `/<name>` expanded client-side to the template                                                 |
| Token quotas                           | ✅                   | Pre-flight + post-call record                                                                  |
| License enforcement                    | ✅                   | Fail-closed on expired/suspended                                                               |
| Content policy                         | ✅                   | Regex rules evaluated server-side                                                              |
| Audit trail (IP, UA, email)            | ✅                   | Included on every chat completion                                                              |
| Enterprise agent tools (web search)    | ✅                   | Gateway executes server-side tools; composer toggles via `tool_preferences`                    |
| MCP integrations (mentioned by name)   | ✅                   | Gateway agentic loop executes remote MCP tools                                                 |
| MCP per-user OAuth (`per_user_oauth`)  | ❌                   | Sign-in and revocation happen in Desktop, TUI or VS Code; the WebUI only uses a `ready` server |
| Managed plugins                        | ❌                   | Dynamic loading needs a host agent                                                             |
| Shadow AI Discovery                    | ❌                   | Host-level scan (VS Code extensions, installed CLIs)                                           |
| Host filesystem tools (read/grep/bash) | ❌                   | Require a local Ellmgate agent with workspace access                                           |

## Gateway mode

Setting **`VITE_ELLMGATE_GATEWAY_URL`** is **required**. The chat pipeline uses the Ellmgate Rust gateway:

- `POST /api/v1/sessions/{sessionId}/turns` on the gateway streams the response (SSE) using the OIDC Bearer token — no local Ellmgate process required. WebUI sessions are server-held, so the body carries only the new `user` message (`buildTurnRequest` in `src/hooks/gateway-turn-request.ts`) and the gateway builds the context from the stored history ([session history](https://docs.ellmgate.ai)). Each frame is a gateway `TurnEvent`, decoded with the generated schemas in `@vindcom/platform-core/gateway-api` ([Gateway native API](https://docs.ellmgate.ai)).
- Sessions and messages persist in the gateway's Postgres database with content encrypted at rest per user.
- Model allowlist and provider credentials come from Admin Console; the browser never sees an LLM API key.

```bash
VITE_ELLMGATE_GATEWAY_URL=https://gateway.example.com bun --cwd packages/webui dev
```

### Tool approvals

When the agent's (persona's) permission rules set an MCP tool to `ask`, `ask_every_time` or the legacy `ask_allow_session`, the gateway pauses the turn before it runs the tool and sends `turn.approval.requested` (`{id, toolName, serverName, argumentsSummary, sessionApproval, expiresAt}`). The WebUI maps it to an `approval_requested` delta ([`src/utils/parse-native-gateway-sse.ts`](./src/utils/parse-native-gateway-sse.ts)), keeps it in the streaming turn's pending approvals ([`src/hooks/gateway-chat-stream.ts`](./src/hooks/gateway-chat-stream.ts)) and shows a prompt at the end of the thread, under the activity line, which reads "Waiting for your approval…" while any prompt is pending ([`src/utils/gateway-chat-activity-status.ts`](./src/utils/gateway-chat-activity-status.ts)).

The prompt ([`src/components/tool-approval-prompt.tsx`](./src/components/tool-approval-prompt.tsx)) is titled "Allow `<tool>` on `<server>`?" and shows the arguments summary in a monospace block. The tool name, server name and summary are untrusted: they are cleaned by `plainRefusalText` (`@ellmgate-ai/sdk/refusal-text`: no control characters, escape sequences or direction overrides) and rendered only as text nodes, never as Markdown or HTML. The answers are the shared `ApprovalActions` buttons from `packages/ui` with the kit strings `kit.permit.*`: **Allow this time** (`allow_once`), **Allow for this session** (`allow_always`, offered only when `sessionApproval` is true; the WebUI passes this label through the `alwaysLabel` prop, so other clients keep their `kit.permit.always` wording) and **Deny** (`deny`; the model is told and the turn carries on). Under the arguments one line says "Allow for this session covers only this exact call (this tool with these same arguments) for the rest of this chat." The gateway takes no reason, so "Deny and explain" is not offered. Answering shows no toast; only a failed send shows feedback.

`decideToolApproval` ([`src/api/gateway-client.ts`](./src/api/gateway-client.ts)) sends `POST /api/v1/sessions/{sessionId}/approvals/{approvalId}/decision` with exactly `{"decision": "allow_once" | "allow_always" | "deny"}` (`ToolApprovalDecision`, strict), through the same authenticated request helper and headers as the other gateway calls. It answers `{ok: true}` on `204`, `{ok: false, code: "approval_not_pending"}` on `404` (expired, already answered or not yours) and `{ok: false, code: "allow_always_not_permitted"}` on `409` (the policy asks every time); any other refusal throws `GatewayRequestError`. The buttons are disabled while the answer is sent and stay disabled until `turn.approval.resolved` (`{id, outcome}`: `allowed_once`, `allowed_for_session`, `denied` or `timed_out`) removes the prompt. A `404` drops the prompt and shows "That tool request is no longer waiting for an answer."; a `409` says the administrator requires approval every time and keeps **Allow this time** and **Deny**; any other failure says the answer could not be sent and re-enables the buttons. Pending prompts are cleared when the turn finishes, fails or is stopped; the gateway denies automatically when the approval expires (`expiresAt`) or the stream closes (tab closed, turn stopped).

### Organisation policy stops and unavailable tools

When an organisation policy block ends a turn, `turn.finished` carries `finishReason: "policy_blocked"`, or `"policy_block_limit"` when the per-turn or per-session block limit is reached, with `refusalClass` naming the kind of action. This is not a failed turn: the text streamed so far stays, and a calm `role="status"` line on `--info` and `--info-soft` above the composer says "Your organisation's policy blocked <action>. The agent stopped so you can review." or, for the limit, "Your organisation's policy blocked <action> again, so the agent stopped." ([`src/utils/policy-turn-notice.ts`](./src/utils/policy-turn-notice.ts)). `<action>` is the class label from `PolicyRefusalClasses` (`@vindcom/platform-core/schemas/policy-refusal-classes`, for example "network access"); a missing or unknown class reads "an action". No rule, pattern or policy name is ever shown.

After `policy_blocked` the notice offers **Retry** and **Continue without it** ([`src/components/policy-stop-notice.tsx`](./src/components/policy-stop-notice.tsx), real buttons in a labelled group, keyboard reachable). Retry sends "Try that again." so the model issues the call again under the current policy; Continue without it sends "Continue without that action." (`POLICY_RETRY_PROMPT`, `POLICY_CONTINUE_PROMPT`, the same prompts as the other clients). Both go through the normal send path with the current model and agent, and the draft in the composer is left alone. A `policy_block_limit` stop shows the notice without choices.

A session the gateway holds at the per-session limit carries `policyHold` with `acknowledgementRequired: true`, on `turn.finished` and on the session in the session list, so the hold survives a reload. The WebUI then shows a warning-tone card titled "Paused by your organisation's policy" (`role="alert"`) saying the chat is paused, with an outlined **Retry** and the filled **Continue without it**. Either choice first calls `acknowledgePolicyHold` (`POST /api/v1/sessions/{sessionId}/policy-hold/acknowledgement`, `204`) and then sends its prompt; if the acknowledgement fails the chat stays paused and the composer says "The chat could not be resumed. Check your connection and try again.". While the hold waits, sending, retrying and editing are refused in the browser with "This chat is paused. Choose Retry or Continue without it before you send anything else." and the draft is kept; a turn the gateway still refuses answers `409 policy_hold`, shown with its own text. State: [`src/hooks/gateway-policy-hold.ts`](./src/hooks/gateway-policy-hold.ts) (the session list is the source of truth after each reload; a hold from `turn.finished` applies at once).

When the gateway could not load the organisation's tool policy or managed tools for a turn, the turn response carries `x-ellmgate-tools-unavailable: 1` and the reply runs without gateway tools. The WebUI shows "Tools are unavailable for this reply because your organisation's tool settings could not be loaded. Try again shortly." above the composer, the same way as the attachments-omitted notice ([`src/utils/tools-unavailable-notice.ts`](./src/utils/tools-unavailable-notice.ts), read in [`src/utils/sse-fetch.ts`](./src/utils/sse-fetch.ts)). Both notices clear when the next turn starts or another chat is opened.

A direct gateway call refused by Tool Access policy answers `403` with code `policy_blocked` (header `x-ellmgate-error-code` and body `error.code`); the WebUI shows the fixed text "Blocked by your organisation's policy." ([`src/utils/gateway-failure.ts`](./src/utils/gateway-failure.ts)) and never the server's message.

`useWebuiSessions` is swapped for `useGatewayChat` (`src/hooks/use-gateway-chat.ts`), which mirrors the same return surface so the rest of the UI is unchanged.

## Development

From the repository root:

```bash
bun run dev:webui
```

**Community mode** (no `VITE_ELLMGATE_SSO_*`, dev CSP allows `http://localhost`):

```bash
bun run dev:webui:community
```

Uses tracked [`.env.community`](./.env.community), clears any `VITE_ELLMGATE_SSO_*` exported in your shell (from an earlier enterprise build), and runs Vite in `community` mode. Admin Console must be in local auth mode (`GET /api/v1/sign-in-settings` → `mode: "local"`). Do **not** use `bun run build && vite preview` for community — production bundles require HTTPS admin URLs and a strict CSP.

Or from this package:

```bash
bun --cwd packages/webui dev
bun --cwd packages/webui dev:community
```

The Vite dev server listens on **port 4455** by default. Open `http://localhost:4455`.

You also need a running **Gateway** and **Admin Console** reachable from the browser, with `VITE_ELLMGATE_GATEWAY_URL` and `VITE_ELLMGATE_ADMIN_CONSOLE_URL` set in `.env.local` or `.env` (see [`.env.example`](./.env.example)).

### No local engine

The WebUI talks only to the gateway. It does not reach the local Ellmgate engine, so the dev server has no engine proxy and the WebUI imports nothing from the engine SDK. Its chat thread types are its own (`src/types/chat-thread.ts`), built from the gateway's session and message rows in `src/hooks/gateway-chat-rows.ts`.

### Model output and images

Model output is untrusted. Remote images in model-generated Markdown are not loaded: they render as a link placeholder that shows the image's domain, and the user can open the link deliberately. `data:` and `blob:` images still render. The page CSP in [`index.html`](./index.html) sets `img-src 'self' data: blob:`, and model-generated artifact previews render under their own restrictive policy.

### Unit tests

```bash
NODE_ENV=test bun --cwd packages/webui test
```

`bunfig.toml` preloads `@ellmgate-ai/ui/testing/solid-preload`, which compiles `.tsx`/`.jsx` with `babel-preset-solid` (DOM output, the same preset `vite-plugin-solid` uses) and loads the browser build of `solid-js`. Bun cannot compile Solid JSX natively: Bun 1.3 emitted `React.createElement` and Bun 1.4 emits `jsxDEV` imports from `solid-js/jsx-dev-runtime`, which Solid does not export. The WebUI suite runs without a DOM, so keep logic that tests need in plain `.ts` modules (for example `src/components/inline-image-mime.ts`) rather than in components. A component test that must render and click (for example [`src/components/tool-approval-prompt.test.tsx`](./src/components/tool-approval-prompt.test.tsx)) registers Happy DOM (`@happy-dom/global-registrator`) in its own `beforeAll`, imports the component and `solid-js/web` dynamically after that, and unregisters in `afterAll`, so the rest of the suite still runs without a DOM.

### Boot splash

This is a client-rendered SPA, so `#root` stays empty until the module graph loads and Solid mounts —
an unavoidably blank window whose length is the bundle load, not the server. [`index.html`](./index.html)
therefore paints a boot splash: the Ellmgate mark, breathing, with a soft highlight sweeping through
it. `logo-mark-eg.png` is raster with no vector source, so its own alpha is used as a CSS `mask` on
the sweeping band — the highlight travels through the mark's silhouette while the underlying `<img>`
keeps the real brand colours. Matches the Admin Console's splash (`packages/admin-console/src/app.html`).

The CSP here is `script-src 'self'` with **no** `unsafe-inline`, which shapes the implementation:

- **Reveal is pure CSS.** A `250ms`-delayed fade-in animation, so a boot that beats the delay never
  reveals the splash and there is no flash on fast loads. No inline script is involved.
- **Dismissal comes from the bundle** — `dismissBootSplash()` in [`src/lib/boot-splash.ts`](./src/lib/boot-splash.ts),
  called from [`src/entry.tsx`](./src/entry.tsx) after `render()`. It freezes the splash at its current
  computed opacity before transitioning to `0`, so dismissal never flashes it into view mid-fade-in.
- Styled with literal token values, because `index.css` is not guaranteed to have loaded yet.
- Defaults to **dark**, matching the WebUI's own default theme and its forced-dark pre-auth routes.
  `seedWebuiDocumentTheme()` runs at entry import time, so `html[data-webui-theme="light"]` flips the
  splash to light before it is dismissed.
- Honours `prefers-reduced-motion` (sweep dropped, plain opacity pulse).

Because no inline script is permitted, there is **no watchdog timer**: if the bundle itself fails to
load, the splash stays up rather than revealing an empty `#root`. Errors _after_ the bundle loads are
handled by the `ErrorBoundary` in `entry.tsx`.

### IdP redirect URI

Register a redirect URI with your identity provider that matches **this app’s origin**:

| Environment                | Example redirect URI                  |
| -------------------------- | ------------------------------------- |
| Local WebUI (default port) | `http://localhost:4455/auth/callback` |

The app defaults to `${window.location.origin}/auth/callback` unless you set `VITE_ELLMGATE_REDIRECT_URI`. **WebUI and [`packages/desktop/ui`](../desktop/ui) use different ports**, so they need **separate** redirect URIs registered on the IdP if you run both locally.

## Configuration

For development, copy [`.env.example`](./.env.example) to `.env.local` and adjust. The production image reads the same variables from the container environment at start-up (see Container image); nothing is baked in at build time.

`VITE_ELLMGATE_ALLOW_LOCAL_HTTP=true` is a development switch. Vite reads `.env`, `.env.local` and `.env.<mode>` itself, so `bun run dev:webui` needs no launcher. The dev server puts the switch into its `/runtime-config.js` (`WebuiRuntimeConfig.developmentValues` in [`deploy/runtime-config.ts`](./deploy/runtime-config.ts), used only by the `apply: "serve"` plugin in [`vite.config.ts`](./vite.config.ts)), because once that script has loaded the WebUI reads every setting from it. The container writes its runtime config with `WebuiRuntimeConfig.values`, which never includes the switch, and `WebuiSettings.allowsLoopbackHttp` ([`src/config/runtime-settings.ts`](./src/config/runtime-settings.ts)) also requires `import.meta.env.DEV`, which a production build replaces with `false`. With the switch, the gateway URL must be a numeric loopback address such as `http://127.0.0.1:8787`; `http://localhost` is refused.

| Variable                               | Purpose                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `VITE_ELLMGATE_GATEWAY_URL`            | **Required.** Gateway base URL for chat: `https`, or `http` on a loopback address in development only |
| `VITE_ELLMGATE_ADMIN_CONSOLE_URL`      | Admin Console base URL for bootstrap, models, personas                                                |
| `VITE_ELLMGATE_ALLOW_LOCAL_HTTP`       | `true` lets the dev server use `http` to a loopback gateway and console; builds and images ignore it  |
| `VITE_ELLMGATE_SSO_DISCOVERY_URL`      | OIDC discovery document URL                                                                           |
| `VITE_ELLMGATE_SSO_CLIENT_ID`          | Client ID of the WebUI's own SPA app registration (the console's **WebUI client ID**)                 |
| `VITE_ELLMGATE_SSO_SCOPES`             | Space-separated scopes                                                                                |
| `VITE_ELLMGATE_REDIRECT_URI`           | Override callback URL (default `${origin}/auth/callback`)                                             |
| `VITE_ELLMGATE_WEBUI_USE_ADMIN_MODEL`  | Send the console's model selection with each turn: `true` (default) or `false`                        |
| `VITE_ELLMGATE_WEBUI_APP_NAME`         | Optional document/continue title (default `Ellmgate WebUI`)                                           |
| `VITE_ELLMGATE_WEBUI_APP_PRODUCT_NAME` | Login product title next to the mark (default `Ellmgate`)                                             |
| `VITE_ELLMGATE_WEBUI_APP_TAGLINE`      | Login product subtitle (default `WebUI`)                                                              |
| `ELLMGATE_WEBUI_CONNECT_SRC`           | Container only. Extra origins for the production `connect-src` (space or comma separated)             |
| `ELLMGATE_WEBUI_HSTS`                  | Container only. `auto` (default), `always` or `off`; see Production security headers                  |

### Production security headers

`vite dev` keeps the permissive meta policy in [`index.html`](./index.html) (`connect-src 'self' https: http: ws: wss:`) so local gateways and consoles on any port work. A production build (`vite build`) replaces it with a strict policy (`WebuiCsp.withMetaPolicy`, [`src/config/content-security-policy.ts`](./src/config/content-security-policy.ts), applied by the `ellmgate-webui-production-csp` plugin in [`vite.config.ts`](./vite.config.ts)), and the images serve the same policy as a response header:

- `connect-src` is `'self'` plus exactly the origins the WebUI talks to: the gateway (`VITE_ELLMGATE_GATEWAY_URL`), the admin console (`VITE_ELLMGATE_ADMIN_CONSOLE_URL`: Community sign-in, token refresh, revocation and bootstrap) and, for Enterprise SSO, the identity provider's discovery origin (`VITE_ELLMGATE_SSO_DISCOVERY_URL`, or the one derived from the provider, tenant and domain). Chat streaming is SSE over `fetch` to the gateway, so no `ws:` or `wss:` source is needed. Each origin must be `https`, or `http` on a loopback address; any other value stops the container at start-up (`WebuiCsp.InvalidOrigin`) instead of serving a policy that silently breaks sign-in. There is never a bare scheme or `*`.
- If the identity provider's token endpoint is on a different origin than its discovery document (some generic OIDC providers), add that origin with `ELLMGATE_WEBUI_CONNECT_SRC`. Entra ID, Okta, Auth0 and Keycloak serve both from one origin; Google is exchanged through the console's token proxy.
- The rest of the policy is unchanged from the development page: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:` (attachment and staged-image previews are `blob:` URLs), `font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'`. The header adds `frame-ancestors 'none'`, which a meta policy cannot carry.

### Container image

Both WebUI images ([`Dockerfile`](./Dockerfile) and the Enterprise WebUI image) run nginx on `cgr.dev/chainguard/nginx`, pinned by digest, as uid and gid 65532, with no shell. The build takes no deployment values: the only build argument is `ELLMGATE_VERSION`. The image's entry point is `ellmgate-webui`, compiled with `bun build --compile` from [`deploy/container-main.ts`](./deploy/container-main.ts). At start-up it ([`deploy/container-start.ts`](./deploy/container-start.ts)):

1. validates the environment (`WebuiRuntimeConfig.validate`, [`deploy/runtime-config.ts`](./deploy/runtime-config.ts)) and refuses to start, with a message naming the variable, when `VITE_ELLMGATE_GATEWAY_URL` is missing or any origin or the HSTS mode is invalid;
2. writes into `/var/lib/ellmgate-webui`: the full nginx configuration (`WebuiNginx.render`, [`deploy/nginx-conf.ts`](./deploy/nginx-conf.ts)), `runtime-config.js` (only the WebUI settings listed in `WebuiSettings.KEYS`, [`src/config/runtime-settings.ts`](./src/config/runtime-settings.ts), encoded as data) and `index.html` with the meta policy for this environment;
3. starts nginx in the foreground and forwards stop signals to it.

`index.html` loads `/runtime-config.js` before the app, and the app reads its settings through `WebuiSettings.read`: from that config in the image, and from Vite's environment in development, where the `ellmgate-webui-runtime-config` plugin serves the same script. The container's `HEALTHCHECK` runs `ellmgate-webui health`, which fetches `/index.html` on port 8080. Compose runs the image under the `webui` profile with a read-only root and `tmpfs` mounts for `/var/lib/ellmgate-webui`, `/var/lib/nginx/tmp` and `/run`.

Every response, including errors and static assets, carries `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and `Permissions-Policy: camera=(), geolocation=(), microphone=(self), display-capture=()`; `server_tokens` is off. `index.html` and the SPA fallback answer `Cache-Control: no-cache`, so a new build is picked up at once; `runtime-config.js` answers `no-store`; hashed assets stay `public, immutable` for a year.

The container listens on plain HTTP behind a TLS-terminating proxy and cannot see the client's scheme itself, so `Strict-Transport-Security: max-age=63072000` follows `ELLMGATE_WEBUI_HSTS`:

| Value            | Behaviour                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `auto` (default) | Sent only when the proxy sets `X-Forwarded-Proto: https`. Browsers ignore HSTS on plain HTTP in any case. |
| `always`         | Sent on every response. Use it when the proxy does not set `X-Forwarded-Proto` but always serves HTTPS.   |
| `off`            | Never sent, for example when the proxy already adds HSTS.                                                 |

The value never carries `includeSubDomains` or `preload`, so it cannot affect other hosts under the same domain. Tests: `src/config/content-security-policy.test.ts`, `src/config/runtime-settings.test.ts`, `deploy/nginx-conf.test.ts`, `deploy/runtime-config.test.ts`, `deploy/container-start.test.ts`, `deploy/dockerfile.test.ts` and the Enterprise image test.

### Credentials and stored settings

- `createAuthenticatedFetch` ([`src/utils/authenticated-fetch.ts`](./src/utils/authenticated-fetch.ts)) attaches the bearer token and the device proof only to requests whose origin is the gateway's. Any other URL is sent without `Authorization`, and caller-supplied `Authorization`, `DPoP` and device-proof headers are always stripped. Every caller of the helper talks to the gateway; the console bootstrap and Community sign-in calls use their own `fetch` with an explicit bearer or none.
- `VITE_ELLMGATE_GATEWAY_URL` is validated when first read (`parseGatewayUrl`, [`src/config/gateway-url.ts`](./src/config/gateway-url.ts)) with the same rule as the Community sign-in issuer (`AuthMode.isSecureUrl`): `https` without credentials, and `http` only for a loopback address in a development build. Anything else shows the "Gateway not configured" screen.
- The enrolment settings cached in `localStorage` (`ellmgate:enterprise:enrollment`) are parsed with a strict Zod schema (`EnrollmentConfig`, [`src/utils/enterprise-tokens-enrollment.ts`](./src/utils/enterprise-tokens-enrollment.ts)); malformed, oversized or unexpected data is treated as absent and the WebUI falls back to its build settings.
- Sign-out revokes the Community refresh token at the console before clearing the in-memory tokens, best effort and within three seconds; see [Community authentication](https://docs.ellmgate.ai), "Sign-out".

### Client diagnostic events

Failures that happen only in the browser are reported to the gateway (`POST /api/v1/client-events`, see the [gateway README](../gateway/README.md#client-diagnostic-events-post-apiv1client-events)), so they show up in the gateway log under `ellmgate_gateway::client_events` next to the server-side records.

- What is recorded, and where: `sign_in_failed_client` when the Community sign-in form fails client-side validation or the request never completes ([`src/utils/community-sign-in.ts`](./src/utils/community-sign-in.ts); a refusal the console answered is not reported, because the console already audits it as `local.app_sign_in`); `bootstrap_failed` when the console bootstrap is refused or unreachable ([`src/context/enterprise-auth-gate.tsx`](./src/context/enterprise-auth-gate.tsx)); `gateway_unreachable` or `boundary_error` from the error boundary ([`src/entry.tsx`](./src/entry.tsx), classified by `boundaryClientEvent` in [`src/utils/summarise-boundary-error.ts`](./src/utils/summarise-boundary-error.ts)); `provider_refused` with the gateway request id when a provider refusal is shown ([`src/utils/gateway-refusal.ts`](./src/utils/gateway-refusal.ts)); `fetch_failed` when a gateway JSON call fails in transport ([`src/api/gateway-client.ts`](./src/api/gateway-client.ts); a request the caller cancelled is not reported).
- An event holds only a closed code, a route template (`/`, `/login`, `/auth/callback`, `/shared/:id` from `BASE_ROUTES` in [`src/utils/client-events.ts`](./src/utils/client-events.ts), a route the Enterprise extension registers through `registerClientEventRoute` in [`src/utils/client-event-reporter.ts`](./src/utils/client-event-reporter.ts), otherwise `other`; a template that does not fit the generated `ClientEventRoute` pattern is sent as `other`, and the Community WebUI names no Enterprise route; the gateway accepts only the templates its edition allows, see the [gateway README](../gateway/README.md#client-diagnostic-events-post-apiv1client-events)), a closed `errorCode`, a request id that parses as a UUID, the WebUI version and the time. The reporter ([`src/utils/client-events.ts`](./src/utils/client-events.ts)) builds each event from those values and validates it with the generated `ClientEvent` schema; an `errorCode` or request id that does not match is dropped, and an event that does not validate is not kept. No message, stack, URL, email, credential or prompt can reach it.
- Before sign-in, events stay in memory for this tab only (at most 20, the first ones kept) and are sent after the next successful sign-in. They are lost on a full page load, including the Enterprise IdP redirect and the gate's "Retry sign-in", which reloads the page. While signed in, events are sent in one batch at most every 5 seconds through the authenticated gateway fetch (`createAuthenticatedFetch`, which calls `fetch` bound to `globalThis`). The sender is attached by [`src/components/client-events-reporting.tsx`](./src/components/client-events-reporting.tsx) inside the auth gate and stays usable for 15 seconds after the gate unmounts, so an error-boundary event is still delivered.
- Reporting never throws, never blocks the UI and never retries: a batch that fails is dropped. A report raised while a batch is being sent is ignored, and the send path itself records nothing, so a failing report cannot cause another one. The gateway origin is already in the CSP `connect-src`.

### Routes (enterprise)

| Path             | Role                                                                       |
| ---------------- | -------------------------------------------------------------------------- |
| `/login`         | Dedicated sign-in page; starts IdP PKCE from the primary button            |
| `/auth/callback` | OIDC redirect URI; exchanges `code` for tokens, then sends the user to `/` |
| `/`              | Main app behind `EnterpriseAuthGate` (bootstrap after tokens exist)        |

## Troubleshooting

- **Redirect URI mismatch** — IdP error after login: ensure the registered redirect exactly matches WebUI (scheme, host, port, path `/auth/callback`).
- **Missing `VITE_ELLMGATE_GATEWAY_URL`** — App fails at startup by design; set the gateway URL in `.env.local`.
- **Bootstrap failed** — Check Admin Console URL, network, and that the bearer token is accepted (Admin Console logs). A console refusal shows its closed code (for example `account_suspended`, `enrolled_device_required` or `license_required`) with a matching message; codes outside `DeviceBootstrapRefusalCode` ([`packages/platform-core/src/api/device-bootstrap.ts`](../platform-core/src/api/device-bootstrap.ts)) and any server text are never shown. A console the browser cannot reach shows "Can't reach the Admin Console". The failure is also reported as a `bootstrap_failed` client event once a later sign-in succeeds in the same tab.
- **CORS / bootstrap blocked in browser** — Admin Console must send `Access-Control-Allow-Origin` for the WebUI origin. In development, Admin Console allows `localhost:4455` in [`hooks.server.ts`](../admin-console/src/hooks.server.ts). For staging/production WebUI, set **`ADDITIONAL_CORS_ORIGINS`** on the Admin Console server.
- **Agent picker empty** — Personas must be **enabled** and **visible** (`hidden: false`) in Admin Console. Check **`GET …/api/v1/personas`** (200) after sign-in.
- **Web search unavailable** — Enable it in Admin Console (Integrations → Web Search); use the composer Tools menu to enable it per session.

## Build

```bash
bun --cwd packages/webui build
```

Output is written to `dist/`.

## Stack

SolidJS, Vite, Tailwind 4, `@solidjs/router`, `@vindcom/enterprise-core` (OIDC discovery), and shared UI from `@ellmgate-ai/ui`, aligned with `packages/desktop/ui`.

Contributor pointers live in this package's agent guide, which is not part of the Community tree. End-user documentation: [WebUI Getting Started](../webdocs/src/content/docs/webui/getting-started.mdx).
