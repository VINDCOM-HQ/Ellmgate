<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/ellmgate-full-logo-light.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/ellmgate-full-logo.svg" />
    <img src="assets/brand/ellmgate-full-logo.svg" alt="Ellmgate" width="420" />
  </picture>
</p>

<p align="center">
  <sub>by</sub><br/>
  <img src="assets/brand/vindcom-transparent.svg" alt="VINDCOM" width="140" />
</p>

<p align="center">
  <strong>AI agents your security team will actually approve.</strong>
</p>

<p align="center">
  The enterprise AI coding platform with centralised governance, OIDC sign-in,<br/>
  policy enforcement, and a full audit trail, so your developers ship faster<br/>
  without your CISO losing sleep.
</p>

<p align="center">
  <a href="#why-we-built-it">Our Story</a> &middot;
  <a href="#why-ellmgate">Why Ellmgate</a> &middot;
  <a href="#admin-console">Admin Console</a> &middot;
  <a href="#the-agent">The Agent</a> &middot;
  <a href="#messaging-integrations">Integrations</a> &middot;
  <a href="#deployment">Deployment</a> &middot;
  <a href="#run-from-source">Run from Source</a> &middot;
  <a href="https://docs.ellmgate.ai/">Docs</a> &middot;
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/15%2B_AI_providers-supported-4f46e5" alt="Providers" />
  <img src="https://img.shields.io/badge/platforms-linux%20%C2%B7%20macos%20%C2%B7%20windows-0ea5e9" alt="Platform" />
  <img src="https://img.shields.io/badge/surfaces-CLI%20%C2%B7%20Desktop%20%C2%B7%20Web%20%C2%B7%20VS%20Code%20%C2%B7%20Teams%20%C2%B7%20Slack%20%C2%B7%20Discord%20(Enterprise)-10b981" alt="Surfaces" />
  <img src="https://img.shields.io/badge/licence-fair--code-22c55e" alt="Licence" />
</p>

<br/>

<p align="center">
  <img src="assets/readme/marketing-hero.jpg" alt="Govern every AI agent your teams run. The Ellmgate admin console dashboard beside a terminal session." width="960" />
</p>

<br/>

---

<br/>

## Documentation

The full documentation is at **[docs.ellmgate.ai](https://docs.ellmgate.ai/)**.

| Section            | Start here                                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Getting started    | [How Ellmgate works](https://docs.ellmgate.ai/platform/platform-overview/) · [Install Ellmgate](https://docs.ellmgate.ai/platform/getting-started/) · [Enrol and sign in](https://docs.ellmgate.ai/getting-started/enrol-and-sign-in/)             |
| Deploy and operate | [Requirements](https://docs.ellmgate.ai/deploy/requirements/) · [Install with Docker Compose](https://docs.ellmgate.ai/deploy/docker-compose/) · [Upgrades](https://docs.ellmgate.ai/deploy/upgrades/)                                             |
| Admin Console      | [Tour of the console](https://docs.ellmgate.ai/admin-console/getting-started/) · [Models](https://docs.ellmgate.ai/admin-console/models/) · [Policies](https://docs.ellmgate.ai/admin-console/policies/)                                           |
| Desktop            | [Installation](https://docs.ellmgate.ai/desktop/installation/) · [Getting started](https://docs.ellmgate.ai/desktop/getting-started/)                                                                                                              |
| Terminal (TUI)     | [Overview](https://docs.ellmgate.ai/tui/) · [Installation](https://docs.ellmgate.ai/tui/installation/)                                                                                                                                             |
| VS Code            | [Overview](https://docs.ellmgate.ai/vscode/) · [Installation](https://docs.ellmgate.ai/vscode/installation/)                                                                                                                                       |
| WebUI              | [Getting started](https://docs.ellmgate.ai/webui/getting-started/) · [Deploying the WebUI](https://docs.ellmgate.ai/webui/deployment/)                                                                                                             |
| Build from source  | [Run from source](https://docs.ellmgate.ai/build/run-from-source/) · [Build release images and packages](https://docs.ellmgate.ai/build/)                                                                                                          |
| Reference          | [Environment variables](https://docs.ellmgate.ai/reference/environment-variables/) · [Ports and endpoints](https://docs.ellmgate.ai/reference/ports-and-endpoints/) · [Engine API and SDK](https://docs.ellmgate.ai/reference/engine-api-and-sdk/) |

The documentation source is in [`packages/webdocs`](packages/webdocs/). For contributing, see the [Developer Guide](./DEVELOPMENT.md) and [CONTRIBUTING.md](./CONTRIBUTING.md); for the threat model, see [SECURITY.md](./SECURITY.md).

<br/>

---

<br/>

## Why We Built It

Ellmgate started with a simple frustration. AI coding agents were changing how software gets written, and organisations wanted them, but every option asked for something in return: send prompts and source code to someone else's cloud, scatter provider keys across laptops, or trust a tool that nobody in security could see inside. So teams either banned the agents or used them quietly without approval, and neither ends well.

We set out to build the version we would want to run ourselves. Ellmgate runs on your own infrastructure. The people responsible for security choose the models, tools, policies and budgets. Every request goes through your own gateway, and every action leaves an audit trail. Community Edition is fair-code and free to self-host, because keeping AI under control shouldn't be a luxury.

### Who We Are

Ellmgate is built by a small team at VINDCOM:

- **BinChicken**, co-founder
- **Nomad**, co-founder

We go by our handles here. Two people, a lot of coffee and a firm belief that AI agents and good security can get along.

### Beta, and Built in the Open

Ellmgate is in beta. It is already useful, but there are rough edges, and things will change as we learn from the people running it. We think it can become a fantastic product, and we would rather get there with the community than on our own.

If you try it, we would love to hear from you: bug reports, feature ideas, docs fixes and pull requests are all welcome. Come and say hello on [Discord](https://discord.gg/9K7QvUmAuP), open an issue, or email [support@vindcom.com.au](mailto:support@vindcom.com.au).

<br/>

---

<br/>

## Why Ellmgate

Most AI coding tools are built for individuals. Ellmgate is built for **teams that answer to compliance**.

<table>
<tr>
<td width="50%" valign="top">

### The problem

- Developers adopt AI tools faster than security can review them
- API keys and credentials scattered across individual machines
- No visibility into what the AI is doing, reading, or changing
- No way to enforce model policies, tool restrictions, or file access rules
- Audit and compliance teams have zero coverage over AI-assisted work

</td>
<td width="50%" valign="top">

### How Ellmgate solves it

- **One platform**, centrally managed by your admin team
- **Zero developer-managed credentials**: all API keys provisioned and encrypted by admins
- **Full audit trail** of every agent action, tool call, and model interaction
- **Policy engine** that enforces what models, tools, and files are accessible per role
- **Ed25519-signed config** (`x-ellmgate-config-signature`, verified against a key pinned at enrolment) that developers cannot override or tamper with

</td>
</tr>
</table>

<br/>

> **"Give every developer an AI agent. Give your security team the controls."**

<br/>

---

<br/>

## How It Works

Ellmgate has two halves: the **Admin Console** where your platform team configures everything, and the **Agent** that your developers actually use. Developers never manage API keys, choose models, or configure policies; that is all handled centrally.

```mermaid
flowchart TB
    subgraph Admin["🛡️ Admin Console (SvelteKit)"]
        direction LR
        Providers[Providers]
        Policies[Policies]
        Roles[Roles & RBAC]
        Audit[Audit Trail]
    end

    subgraph Agent["🤖 Ellmgate Agent (TUI core)"]
        direction LR
        Build[Build]
        Plan[Plan]
        Explore[Explore]
        Sub[Sub-agents]
    end

    subgraph Surfaces["💻 Surfaces"]
        direction LR
        Desktop[Desktop]
        Web[Web]
        VSCode[VS Code]
        Teams[Teams]
        Slack[Slack]
        Discord[Discord]
    end

    Admin -- "Ed25519-signed config<br/>(x-ellmgate-config-signature)<br/>+ enrolment tokens" --> Agent
    Agent -. "audit events<br/>+ heartbeat (60s)" .-> Admin
    Agent --- Surfaces

    classDef admin fill:#4f46e5,stroke:#312e81,color:#fff
    classDef agent fill:#10b981,stroke:#065f46,color:#fff
    classDef surfaces fill:#0ea5e9,stroke:#075985,color:#fff
    class Admin admin
    class Agent agent
    class Surfaces surfaces
```

1. **Admins** deploy the Admin Console and configure providers, models, policies, and roles.
2. **Admins** issue one-time enrolment links or MDM installer packages.
3. **Developers** [enrol](https://docs.ellmgate.ai/getting-started/enrol-and-sign-in/) Desktop, VS Code or the TUI, sign in, and start coding. In Community Edition they sign in with a local account on the admin console, which acts as the OIDC issuer. With an Enterprise licence, sign-in goes through your **[identity provider](https://docs.ellmgate.ai/platform/identity-and-sso/)** (Entra ID, Google, Okta, Auth0, Keycloak or any OIDC provider).
4. **No API keys on developer machines.** Ever.

### Enrolment &amp; auth flow

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer
    participant Agent as Ellmgate Agent
    participant Console as Admin Console
    participant IdP as OIDC issuer (console or Enterprise IdP)

    Dev->>Agent: Enrol (one-time enrolment link)
    Agent->>Console: POST /api/v1/device/enrollments (one-time token)
    Console-->>Agent: tenantId, clientId, discoveryUrl, scopes

    Note over Agent,IdP: Authorization code + PKCE over a loopback redirect<br/>device code fallback on SSH or headless hosts

    Agent->>IdP: Authorize (OIDC)
    IdP-->>Dev: Approve in browser
    IdP-->>Agent: ID + access tokens

    Agent->>Console: Bootstrap (signed config, encrypted keys, policies)
    Console-->>Agent: Ed25519-signed bundle (x-ellmgate-config-signature, key pinned at enrolment)

    loop every 60s
        Agent->>Console: Heartbeat (presence, session count)
        Console-->>Agent: Config version, limits, license status
    end

    Agent->>Console: Audit events (tool calls, security findings)
```

<br/>

---

<br/>

## Admin Console

A dedicated SvelteKit dashboard that gives your platform team full control over the AI agent fleet.

<p align="center">
  <img src="assets/readme/admin-console.png" alt="Ellmgate admin console dashboard: active agents, users, roles, policies, token usage, recent activity, and quick actions." width="960" />
</p>

<table>
<tr>
<td width="50%" valign="top">

### Fleet Management

- **Dashboard** with real-time agent fleet monitoring
- **User management** with local accounts (Community) or provisioning from your identity provider (Enterprise)
- **Role-based access control** by role and, with Enterprise SSO, by IdP group
- **Usage tracking** with per-user and per-model cost breakdowns
- **Audit trail** of every agent action across the organisation

</td>
<td width="50%" valign="top">

### Governance & Policy

- **Model catalogue** with encrypted API key storage (AES-256-GCM)
- **Policy builder** to restrict tools, files, and models per role
- **Token budgets** and rate limits per user, team, or role
- **Ed25519-signed config** (`x-ellmgate-config-signature`) distributed to agents and verified against a key pinned at enrolment
- **Managed agent personas** (build, plan, explore, general)

</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top">

### Distribution

- **Enrolment links and MDM installer packages** with one-time enrolment tokens
- **Low-touch deployment**: developers enrol once and authenticate
- **Enrolment management**: track which binaries are deployed where

</td>
</tr>
</table>

### Supported Providers

Configure any combination of 15+ providers in the admin console. Developers see only what you allow.

<details>
<summary><strong>Provider examples</strong></summary>

| Provider     | Example Models              |
| ------------ | --------------------------- |
| Anthropic    | Claude Opus, Sonnet, Haiku  |
| OpenAI       | GPT-5, GPT-4.1, o3, o4-mini |
| Google       | Gemini 2.5 Pro, Flash       |
| AWS Bedrock  | Claude, Titan, Mistral      |
| Azure OpenAI | GPT-4.1, o3                 |
| Mistral      | Large, Medium, Small        |
| xAI          | Grok                        |
| Groq         | LLaMA, Mixtral              |
| Cohere       | Command R+                  |
| OpenRouter   | 100+ aggregated models      |
| Together AI  | Open-source models          |
| Perplexity   | Online search models        |
| Cerebras     | Fast inference              |
| DeepInfra    | Open-source hosting         |
| Vercel       | AI Gateway                  |
| GitLab       | GitLab Duo                  |

</details>

<br/>

---

<br/>

## The Agent

A rich terminal interface (TUI) where developers interact with AI. Built in Rust with Ratatui (`packages/ellmgate-tui`); it runs the same Rust engine (`packages/ellmgate-engine`) that Desktop and VS Code use.

<p align="center">
  <img src="assets/readme/product-demo.png" alt="Ellmgate terminal demo: a tool call blocked by policy, permitted work, and a usage limit, with Desktop, VS Code, and Web beside it." width="960" />
</p>

### Agent Modes

Ellmgate ships with purpose-built agent personas, each tuned for a different workflow:

| Mode        | Purpose                                                             |
| ----------- | ------------------------------------------------------------------- |
| **Build**   | Full agentic coding: reads, edits, runs, tests                      |
| **Plan**    | Architecture and design: explores and plans without modifying files |
| **Explore** | Codebase research: fast, read-only exploration                      |
| **General** | Open-ended conversation and problem-solving                         |

Switch modes mid-session. Admins control which modes are available per role.

### Agentic Tools

The agent does not just chat; it **acts**. It reads your codebase, makes edits, runs commands, searches the web, and delegates to sub-agents, all within the guardrails your admin team defines. The engine registers **25 built-in tools** (the ids returned by `GET /api/v1/tools`); some appear only when the matching feature is on, and admins can disable any of them per role.

| Category       | Tools                                                                                      | What they do                                                    |
| -------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| **Filesystem** | `read` · `write` · `edit` · `apply_patch`                                                  | Read, edit and patch source                                     |
| **Search**     | `grep` · `glob` · `session_search`                                                         | Content, filename and session history search                    |
| **Shell**      | `bash`                                                                                     | Run shell commands with per-rule approval                       |
| **Web**        | `webfetch` · `websearch`                                                                   | Fetch web content through the gateway; live web search          |
| **Agentic**    | `task` · `teammate` · `skill` · `question` · `todowrite`                                   | Delegate to sub-agents, run managed skills, ask, track progress |
| **Modes**      | `plan_enter` · `plan_exit` · `spec_enter` · `spec_exit` · `harness_enter` · `harness_exit` | Switch the session into and out of plan, spec and harness modes |
| **Memory**     | `remember` · `recall`                                                                      | Memory (when enabled)                                           |
| **Office**     | `office_write`                                                                             | Generate Word, Excel and PowerPoint documents                   |

`question` and the mode tools are registered for the interactive clients (TUI, Desktop and the web app). Declarative plugins configured by your admins add their own tools.

### Session Management

Every conversation is persistent and powerful:

- **Undo / Redo**: roll back any agent action, including file changes
- **Session forking**: branch a conversation to explore alternatives
- **Checkpoints**: save and restore session state at any point
- **Session branching**: visualise the conversation tree across forks
- **Background sessions**: kick off sub-agents and continue working

### Terminal Experience

- **Syntax-highlighted diffs** with inline approval
- **Live progress**: see tool calls executing in real time with elapsed timers
- **Typing indicators**: know when the AI is thinking
- **Command palette**: fuzzy-searchable with categories and keybind hints
- **40+ keyboard shortcuts** with vim-style navigation and a built-in cheatsheet
- **Notification centre**: background task completions, errors, MCP status
- **Adaptive prompt hints**: contextual tips that change based on conversation state
- **Themes**: customisable colour schemes
- **File attachments**: drag and drop files into the prompt
- **Shell mode**: run shell commands inline without leaving the agent

### Model Context Protocol (MCP)

Extend the agent with MCP servers: databases, APIs, documentation or custom tools, used as naturally as built-in tools. MCP servers are configured centrally in the Admin Console ([MCP Servers](https://docs.ellmgate.ai/admin-console/mcp-servers/)), approved by an administrator and delivered to each agent in its signed managed configuration. Servers that need each person's own sign-in use [per-user OAuth](https://docs.ellmgate.ai/admin-console/mcp-per-user-oauth/), so credentials never live in a project file.

### Centrally managed configuration

The Admin Console is the only configuration source. Each agent receives a signed managed configuration, verifies it against the pinned config-signing key and refuses anything it cannot verify; it reads no project or user configuration file and no configuration environment variables in release builds. Everything that shapes the agent is managed in the console:

- **Agents and personas**: [Agents](https://docs.ellmgate.ai/configure/agents/) and [Personas](https://docs.ellmgate.ai/admin-console/personas/)
- **Slash commands**: [Commands](https://docs.ellmgate.ai/admin-console/skills-and-commands/#commands)
- **Skills**: [Skills](https://docs.ellmgate.ai/admin-console/skills-and-commands/#skills)
- **Policies**: [Policies](https://docs.ellmgate.ai/admin-console/policies/) and [Sandbox Policies](https://docs.ellmgate.ai/admin-console/sandbox-policies/)
- **AGENTS.md templates**: an administrator can assign a template, which the agent adds to its system prompt from the signed copy ([AGENTS.md Templates](https://docs.ellmgate.ai/admin-console/agents-md/))

<br/>

---

<br/>

## Messaging Integrations

> **Enterprise Edition.** The Teams, Slack and Discord bot hosts are Enterprise components and need an Enterprise licence. They are not part of the Community source tree.

Bring AI-assisted development into the tools your team already uses. Each bot connects to the same Admin Console for centralised governance, policy enforcement, and audit logging.

| Platform            | Features                                                                       |
| ------------------- | ------------------------------------------------------------------------------ |
| **Microsoft Teams** | Conversational AI in channels and DMs, code generation, codebase Q&A           |
| **Slack**           | Threaded conversations, slash commands, code snippets with syntax highlighting |
| **Discord**         | Server-based AI assistant, role-based access, thread-aware conversations       |

All messaging integrations inherit the same RBAC policies, model restrictions, and audit trail as the TUI agent.

<br/>

---

<br/>

## Deployment

### Quickstart (Docker Compose)

The repository ships a `docker-compose.yml` and a `.env.example` for the admin console, the gateway, PostgreSQL and Redis.

```bash
git clone https://github.com/VINDCOM-HQ/ellmgate.git
cd ellmgate
cp .env.example .env
# Fill in the REQUIRED values in .env: DOCKER_TAG, POSTGRES_PASSWORD, ENCRYPTION_KEY,
# GATEWAY_TO_CONSOLE_TOKEN, CONSOLE_TO_GATEWAY_TOKEN and GATEWAY_ENCRYPTION_KEY.
docker compose up -d                       # admin console, PostgreSQL and Redis
docker compose --profile gateway up -d     # add the gateway
```

The admin console settings that matter most:

| Variable            | Example                       | Notes                                                                                        |
| ------------------- | ----------------------------- | -------------------------------------------------------------------------------------------- |
| `ADMIN_CONSOLE_URL` | `https://console.example.com` | Public URL of the console. Required; sign-in redirects and cookies are built from it.        |
| `ADMIN_REDIS_URL`   | `rediss://redis:6380`         | Redis over TLS (`rediss://`). A plain `redis://` URL is refused while `SECURE_COOKIES=true`. |
| `SECURE_COOKIES`    | `true`                        | Keep `true`. Set `false` only for a local, plain-HTTP trial on your own machine.             |
| `ENCRYPTION_KEY`    | `openssl rand -hex 32`        | 64-character hex key for secrets at rest.                                                    |

**First sign-in:** open `ADMIN_CONSOLE_URL/setup`. Setup asks for a one-time **setup code**, which the console prints once to its log on first boot. Read it with `docker logs <console container>` (or `docker compose logs admin-console`), then create the owner account. Community Edition uses local sign-in; signing in through an external identity provider (Entra ID, Okta, Google and others) is an Enterprise capability.

The full walk-through, including the Redis TLS certificates and the gateway trust pin, is in [Install with Docker Compose](https://docs.ellmgate.ai/deploy/docker-compose/). To build the three server images from this repository instead of pulling them, see [Server Images](https://docs.ellmgate.ai/build/server-images/).

**Requirements:** Docker with Compose v2 (PostgreSQL 15+ and Redis 7+ are bundled in the compose file)

### Downloads

Public releases appear on [GitHub Releases](https://github.com/VINDCOM-HQ/ellmgate/releases) as `v<version>`, with the Windows MSI, the Linux packages, the VS Code extension (`.vsix`), CycloneDX SBOMs and `SHA256SUMS`. On Linux, `ellmgate` (engine, TUI and network proxy) is one deb and one rpm, and the Desktop is the `ellmgate-desktop` deb for Debian 12 and Ubuntu 22.04 and 24.04; there is no Desktop for RHEL, so RHEL 8, 9 and 10 hosts install the headless `ellmgate` rpm and use the TUI or the VS Code extension. No file is code-signed yet, so check each one against `SHA256SUMS` before you install it; macOS packages are not published yet and will follow once they are signed and notarised.

The Community server images are published to Docker Hub, tagged with the release version and `latest`; each release lists their digests so you can deploy by digest:

- [vindcomofficial/ellmgate-admin-console-community](https://hub.docker.com/r/vindcomofficial/ellmgate-admin-console-community)
- [vindcomofficial/ellmgate-gateway-community](https://hub.docker.com/r/vindcomofficial/ellmgate-gateway-community)
- [vindcomofficial/ellmgate-webui-community](https://hub.docker.com/r/vindcomofficial/ellmgate-webui-community)

See the documentation for [installation](https://docs.ellmgate.ai/platform/getting-started/), [upgrades](https://docs.ellmgate.ai/deploy/upgrades/) and [device enrolment](https://docs.ellmgate.ai/admin-console/device-enrollment/).

### Agent Distribution

Once the admin console is running, distribute the agent to developers:

1. **Desktop** and the **VS Code extension** (which bundles the TUI in its terminal), enrolled with a one-time enrolment link or an MDM installer package.

2. **Standalone TUI**: ships with the engine in the Windows MSI and in the Linux `ellmgate` deb and rpm, so servers and desktops without the Desktop app can use it. Developers can also [run it from source](#run-from-source) (`bun run dev:tui-rs`).

<details>
<summary><strong>Platform support</strong></summary>

| Platform      | Architectures |
| ------------- | ------------- |
| Linux (glibc) | x64, arm64    |
| Linux (musl)  | x64, arm64    |
| Windows       | x64           |
| macOS         | x64, arm64    |

Desktop and VS Code ship the engine as a single native sidecar binary.

</details>

<details>
<summary><strong>All surfaces</strong></summary>

| Surface             | Technology         | Status                                  |
| ------------------- | ------------------ | --------------------------------------- |
| **TUI**             | Rust native binary | Available                               |
| **Desktop**         | Tauri v2           | Available                               |
| **Web**             | SolidJS            | Available                               |
| **VS Code**         | Extension          | Available                               |
| **Microsoft Teams** | Bot Framework      | Enterprise Edition                      |
| **Slack**           | Bolt SDK           | Enterprise Edition                      |
| **Discord**         | Discord.js         | Enterprise Edition                      |
| **SDK**             | `@ellmgate-ai/sdk` | Available                               |

</details>

<br/>

---

<br/>

## Security

Ellmgate is built for environments where security is non-negotiable.

| Control              | Implementation                                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication       | OIDC: local accounts with the console as issuer (Community) or an external IdP such as **Entra ID**, **Google**, **Okta**, **Auth0** or **Keycloak** (Enterprise); clients use authorization code + PKCE over a loopback redirect with device code fallback |
| Authorisation        | Fine-grained RBAC by role; with Enterprise SSO, roles map to IdP group claims (`idpGroupIds`)                                                                                                                                                               |
| Credential isolation | Secrets sealed server-side with the tenant data key (AES-256-GCM `ek2:` envelope bound to tenant, field and record); never on developer machines                                                                                                            |
| Policy enforcement   | Centrally managed tool, file, URL, and env-var access rules per role; admin policies always override                                                                                                                                                        |
| Config integrity     | Ed25519-signed configuration (`x-ellmgate-config-signature`), verified against a key pinned at enrolment; agents reject forged, expired or replayed config                                                                                                  |
| Network isolation    | Agent HTTP mode binds to loopback only (`127.0.0.1:4096`); optional sandbox-netproxy enforces allowlist                                                                                                                                                     |
| Process isolation    | Optional Windows AppContainer + Job Objects (32 process / 1 GiB cap) via `sandbox-win`                                                                                                                                                                      |
| Token lifecycle      | Short-lived enrolment and session tokens; proactive refresh 2 min before expiry; OS keystore at rest                                                                                                                                                        |
| Audit logging        | Every action recorded in the Postgres `audit_trail` (signed with HMAC), including Desktop and VS Code sign-ins through the engine; a copy in the device OS log is an Enterprise feature                                                                   |

For the full threat model: [SECURITY.md](./SECURITY.md). For how credentials, configuration, devices and audit records are protected: [Security Overview](https://docs.ellmgate.ai/platform/security-overview/).

To report a vulnerability: **support@vindcom.com.au** (see [SECURITY.md](./SECURITY.md))

<br/>

---

<br/>

## Architecture

Polyglot monorepo (TypeScript + Rust + SvelteKit + SolidJS + Astro) powered by [Bun](https://bun.sh) and [Turbo](https://turbo.build).

### Component map

```mermaid
flowchart LR
    subgraph Surfaces["Developer Surfaces"]
        TUI[TUI<br/><sub>ellmgate-tui</sub>]
        Desk[Desktop<br/><sub>Tauri v2</sub>]
        App[Web App<br/><sub>SolidJS</sub>]
        VSC[VS Code Ext<br/><sub>sdks/vscode</sub>]
        Bots[Teams · Slack · Discord<br/><sub>Enterprise</sub>]
    end

    subgraph Runtime["Agent Runtime"]
        Engine[ellmgate-engine<br/><sub>Rust agent engine</sub>]
        Plat[platform-core<br/><sub>RBAC · config sync · usage</sub>]
        Core[enterprise-core<br/><sub>schemas · OIDC · crypto · audit</sub>]
        Plug[plugin SDK]
        Sand[sandbox-netproxy<br/>sandbox-win<br/><sub>Rust</sub>]
    end

    subgraph Control["Control Plane"]
        Console[Admin Console<br/><sub>SvelteKit</sub>]
        GW[Gateway<br/><sub>Rust · Axum</sub>]
        DB[(PostgreSQL)]
        Redis[(Redis)]
    end

    subgraph External["External"]
        IdP["OIDC issuer<br/><sub>console (Community) · Entra · Okta (Enterprise)</sub>"]
        LLM[LLM Providers<br/><sub>15+</sub>]
    end

    TUI & Desk & App & VSC & Bots --> Engine
    Engine --> Plat --> Core
    Engine --> Plug
    Engine --> Sand
    Plat <--> GW
    GW <--> Console
    Console --> DB
    Console --> Redis
    Plat <--> IdP
    Console <--> IdP
    Engine --> LLM

    classDef rt fill:#10b981,stroke:#065f46,color:#fff
    classDef ctrl fill:#4f46e5,stroke:#312e81,color:#fff
    classDef surf fill:#0ea5e9,stroke:#075985,color:#fff
    classDef ext fill:#64748b,stroke:#1e293b,color:#fff
    class Engine,Plat,Core,Plug,Sand rt
    class Console,GW,DB,Redis ctrl
    class TUI,Desk,App,VSC,Bots surf
    class IdP,LLM ext
```

### Repository layout

```
ellmgate/
├── packages/
│   ├── ellmgate-engine/        # Agent engine sidecar (Rust): sessions, tools, permissions, MCP
│   ├── ellmgate-tui/           # Terminal client (Rust + Ratatui)
│   ├── admin-console/          # Admin dashboard (SvelteKit + Drizzle + Postgres + Redis)
│   ├── admin-console-core/     # Shared admin console DB and server helpers
│   ├── gateway/                # LLM gateway (Rust + Axum): auth, quota, budgets, MCP, usage
│   ├── enterprise-core/        # OIDC helpers, audit event schema, shared security utilities
│   ├── platform-core/          # Shared Zod schemas, API contracts and security helpers
│   ├── desktop/                # Native desktop app (Tauri v2 + Rust + SolidJS)
│   ├── desktop-oidc/           # Desktop OIDC sign-in (Rust)
│   ├── webui/                  # Browser chat UI (Vite + SolidJS, experimental)
│   ├── webdocs/                # Documentation site (Astro + Starlight)
│   ├── website/                # Marketing site (Astro)
│   ├── sdk/                    # TypeScript SDK: generated from OpenAPI
│   ├── web-categories/         # Web category data and pack builder
│   ├── web-category-pack/      # Web category pack reader (Rust)
│   ├── sandbox-netproxy/       # Allowlist HTTP/SOCKS5 proxy (Rust, audit log)
│   ├── sandbox-win/            # Windows AppContainer / restricted token (Rust)
│   ├── keychain-helper/        # OS keystore helper (Rust)
│   ├── local-storage-rs/       # Local storage (Rust)
│   ├── platform-log-rs/        # Unified logging (Rust)
│   ├── safe-remove-rs/         # Guarded file removal (Rust)
│   ├── process-self-rs/        # Own executable path and arguments (Rust)
│   ├── product-version-rs/     # Product version for Rust binaries (release/version.json)
│   ├── enrollment-conformance/ # Device enrolment conformance tests
│   ├── ui/                     # Shared UI components (SolidJS + Kobalte + Tailwind)
│   ├── util/                   # Shared utilities (zero-dep helpers)
│   └── script/                 # Build &amp; release scripts
└── sdks/
    └── vscode/                 # VS Code extension (^1.94.0)
```

<br/>

---

<br/>

## Run from Source

No published image or package is needed: you can run every part of Ellmgate Community Edition from a clone of this repository. The step-by-step guide, with exact commands for Windows, macOS and Linux, is **[Run from Source](https://docs.ellmgate.ai/build/run-from-source/)**. It covers PostgreSQL and Redis, the admin console and its first owner account, the gateway, the WebUI, enrolling your development device, and the TUI, Desktop and VS Code extension.

**Prerequisites:** [Bun](https://bun.sh) 1.4.3 &middot; Rust 1.93 (rustup) &middot; PostgreSQL 15 or later and Redis 7, or Docker or Podman to run them &middot; Node.js 22 for the VS Code extension only. On Windows, Git for Windows with `sh` on `PATH` and the Visual Studio C++ build tools.

```bash
git clone https://github.com/VINDCOM-HQ/ellmgate.git
cd ellmgate
bun install --frozen-lockfile
```

Once PostgreSQL, Redis and the `.env` files are set up as the guide describes, run each of these in its own terminal from the repository root:

```bash
bun run setup:local-db                     # Create the console and gateway roles and databases
bun run --cwd packages/admin-console dev   # Admin console on http://localhost:5000 (first owner at /setup)
cd packages/gateway && cargo run           # Gateway on http://localhost:8787
bun run dev:webui                          # WebUI on http://localhost:4455
bun run dev:tui-rs                         # TUI; builds and starts the engine
bun run dev:desktop                        # Desktop app (Tauri)
bun run serve:agent                        # Engine on its own, on http://127.0.0.1:4096
```

To run the server as containers built from this repository rather than pulled from Docker Hub, see [Server Images](https://docs.ellmgate.ai/build/server-images/). For release packages and installers, see [Build from Source](https://docs.ellmgate.ai/build/). [DEVELOPMENT.md](./DEVELOPMENT.md) is the contributor guide: tests (`bun turbo test`), type checks (`bun turbo typecheck`), migrations and code style.

<br/>

---

<br/>

## Editions

Ellmgate is self-hosted and single-tenant: one deployment serves one organisation.

- **Community Edition** is the baseline. It includes the agent clients, the Admin Console, the gateway and the governance controls in this repository.
- **Enterprise Edition** adds capabilities such as enterprise SSO, the messaging bot hosts, HiveMind and advanced gateway controls. Enterprise capabilities need an Enterprise licence activation; their source lives outside the Community tree.

See [Licensing and Activation](https://docs.ellmgate.ai/platform/licensing-and-activation/) and [Editions and Data Handling](https://docs.ellmgate.ai/enterprise/).

For Enterprise licensing enquiries: **contact@vindcom.com.au**

<br/>

---

<br/>

## License

Ellmgate is fair-code software. The Community source in this repository is available under the [Ellmgate Fair-Code License](./licence.md), which permits internal business, personal and non-commercial use, modification and free non-commercial distribution. Enterprise components are governed by the Ellmgate Enterprise License, supplied with Enterprise Edition (support@vindcom.com.au).

The JavaScript SDK (`packages/sdk/js`) is published under the MIT licence; [licence.md](./licence.md) states the scope of each licence.

See [THIRD_PARTY_LICENSES](./THIRD_PARTY_LICENSES) for third-party licence attribution.

The Desktop app began as a fork of [opencode](https://github.com/anomalyco/opencode) (MIT, Copyright (c) 2025 opencode) at release v1.1.53 (commit `579902ace6e9fb925f50b7d9fdf11a6b47895307`). It has since been rewritten, and the opencode copyright and permission notice ship with Desktop and in [THIRD_PARTY_LICENSES](./THIRD_PARTY_LICENSES).

For licensing enquiries: **contact@vindcom.com.au**

<br/>

---

<p align="center">
  <br/>
  <img src="assets/brand/vindcom-transparent.svg" alt="VINDCOM" width="200" />
  <br/>
  <sub>Ellmgate is built and owned by VINDCOM. Enterprise AI, built in Australia.</sub>
  <br/><br/>
</p>
