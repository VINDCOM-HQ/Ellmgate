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

# Ellmgate Admin Console

Web-based administration dashboard for the Ellmgate Enterprise Agent platform. Manages users, roles, policies, AI model access, and audit trails for enterprise deployments.

**Stack:** SvelteKit 3.1 + Svelte 5.57 + Vite 8 + Drizzle 0.45 + PostgreSQL + Redis (ioredis 5.6.1) + Tailwind CSS 4.3, served by `@sveltejs/adapter-node` 6 under Bun. Node.js tooling needs 22.17 or later.

## Architecture

```mermaid
flowchart TB
  subgraph SK["SvelteKit 3 + Svelte 5 (SSR): Port 3000"]
    direction TB
    Routes["src/routes/<br/><sub>UI pages (Svelte 5 runes)</sub>"]
    API["src/api/routes/<br/><sub>/api/v1/* (75+ endpoints)</sub>"]
    Schema["src/schema/<br/><sub>Drizzle tables — see database-architecture.md</sub>"]
    DB["src/db/<br/><sub>Postgres + Redis clients</sub>"]
    Hooks["hooks.server.ts<br/><sub>Request routing + auth</sub>"]
    Server["server.js<br/><sub>TLS wrapper (HTTP/HTTPS)</sub>"]
    Brand["branding/<br/><sub>Built-in logo and icon assets</sub>"]
  end

  Postgres[("PostgreSQL 17 + pgvector")]
  Redis[("Redis<br/><sub>session:* / user_sessions:*</sub>")]

  Hooks --> API
  API --> Schema
  Schema --> DB
  DB --> Postgres
  Hooks --> Redis
  Server --> SK
  Routes --> Brand

  classDef admin fill:#4f46e5,color:#fff,stroke:#312e81
  classDef data fill:#7c3aed,color:#fff,stroke:#4c1d95
  class SK,Routes,API,Schema,DB,Hooks,Server,Brand admin
  class Postgres,Redis data
```

`hooks.server.ts` routes requests: `/api/*` and `/health`/`/ready` go to the API handlers, legacy root icon paths (`/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`) and any `/assets/branding/*` file not built into the static bundle are served from the branding directory, everything else goes through SvelteKit. Sessions are stored in Redis keyed by `session:*` and `user_sessions:*`, fronted by an opaque `__session` cookie with a CSRF double-submit `x-csrf-token`. TTLs: idle 30 min (console) / 60 min (agent); absolute 8 hr / 24 hr.

## Prerequisites

- [Bun](https://bun.sh) 1.4.3
- PostgreSQL 15+ (15 is the minimum; the migration runner refuses older servers). pgvector is needed only for Enterprise extension databases
- Redis 7+
- An identity provider only for **Enterprise SSO**. Community Edition signs people in with local accounts and the console acts as the OIDC issuer

## OIDC / SSO Configuration (Enterprise)

Community Edition needs none of this section: the first owner is created at `/setup` with the one-time setup code, and people sign in with local accounts. With an Enterprise licence, the admin console can instead authenticate users via OIDC Authorization Code flow against an external SSO provider, configured on the Identity Provider page. Supported providers: Microsoft Entra, Google, Okta, Auth0, Keycloak, and generic OIDC. Provider selection is driven by the `SSO_PROVIDER`, `SSO_CLIENT_ID`, `SSO_TENANT_ID`, and `SSO_DISCOVERY_URL` environment variables.

The example below covers Microsoft Entra ID. The steps are analogous for other providers (create an OIDC app, configure redirect URI, capture client ID and secret).

## Microsoft Entra ID App Registration

You need to create an App Registration in your Azure tenant.

### Step 1: Create the App Registration

1. Go to [Azure Portal](https://portal.azure.com) > **Microsoft Entra ID** > **App registrations** > **New registration**
2. Set the following:
   - **Name:** `Ellmgate Admin Console` (or your preferred name)
   - **Supported account types:** "Accounts in this organizational directory only" (Single tenant)
   - **Redirect URI:** Select **Web** and enter:
     ```
     https://admin.yourdomain.com/auth/callback
     ```
     For local development, add a second redirect URI:
     ```
     http://localhost:5000/auth/callback
     ```
3. Click **Register**

### Step 2: Note the IDs

From the app registration **Overview** page, copy:

- **Application (client) ID** → `SSO_CLIENT_ID`
- **Directory (tenant) ID** → `SSO_TENANT_ID`

### Step 3: Create a Client Secret

1. Go to **Certificates & secrets** > **Client secrets** > **New client secret**
2. Set a description and expiry (recommended: 24 months)
3. Copy the **Value** immediately (it won't be shown again) → `SSO_CLIENT_SECRET`

### Step 4: Configure API Permissions

1. Go to **API permissions** > **Add a permission** > **Microsoft Graph** > **Delegated permissions**
2. Add the following:
   - `openid`
   - `profile`
   - `email`
3. Click **Grant admin consent for [your org]**

### Step 5: (Optional) Restrict Access with App Roles or Groups

To restrict which users can access the admin console:

1. Go to **Enterprise applications** > find your app > **Properties**
2. Set **Assignment required?** to **Yes**
3. Go to **Users and groups** > **Add user/group** and assign the admins who should have access

## Quick Start (Local Development)

```bash
# 1. Install dependencies
bun install

# 2. Copy and configure environment
cp .env.example .env
cp ../gateway/.env.example ../gateway/.env
# DATABASE_URL must log in as a dedicated non-superuser role (for example vindcom);
# the console refuses to start as a SUPERUSER or BYPASSRLS role.
# Add a superuser URL for the setup script: POSTGRES_ADMIN_URL=postgresql://postgres:<password>@localhost:5432/postgres

# 3. Create the roles and databases (from the repo root; idempotent)
bun run setup:local-db
# Add --recreate to wipe and recreate both databases: bun run setup:local-db -- --recreate

# 4. Start the dev server (migrations run automatically on boot)
bun run dev          # Full stack on http://localhost:5000
# Or:
bun run dev:api      # Standalone Hono API on http://localhost:5001

# 5. First run only: copy the setup code from the console log (the line starting
#    "First-run setup code:"), open http://localhost:5000/setup, enter it and create
#    the owner account (this also creates the deployment tenant the gateway waits for)
```

`bun run setup:local-db` (`scripts/local-db/setup.ts`) reads `DATABASE_URL` from `packages/admin-console/.env` and `GATEWAY_DATABASE_URL` from `packages/gateway/.env`, creates each role as `NOSUPERUSER NOBYPASSRLS` and makes it the owner of its database, and enables `pgvector` when the server has it; migrations that need `pgvector` stay deferred until it is installed. An Enterprise tree adds its own steps through the local database hooks (`scripts/local-db/hooks.ts`). `bun run db:seed` is only needed for SSO deployments that pre-create the tenant from `SSO_TENANT_ID`.

The gateway can start before the console or before first-run setup: it waits, logging why, until the console reports a deployment tenant (`packages/gateway/src/deployment_tenant.rs`).

### Startup / First Paint

SvelteKit compiles _and executes_ the SSR module graph lazily on the first request. Against a
cleared `node_modules/.vite` that cost ~9s (`/` 2.3s + `/login` 6.5s), and because the dev server's
transform cache is in-memory it was paid again on **every** `bun run dev`. Nothing is flushed while
it happens, so the browser window is genuinely empty and no in-page loader can reach it. Three
mechanisms in `vite.config.ts` and `src/app.html` address it, in the order the window hits them.

**1. Dev holding page** (`adminConsoleDevBootPlugin`, dev only via `apply: "serve"`). The plugin is
listed **first** in `plugins` so its connect middleware runs ahead of SvelteKit's. Until warmup
finishes it answers navigation requests — `sec-fetch-dest: document`, falling back to the `Accept`
header, excluding `/@`, `/node_modules/`, `/src/`, `/.well-known/`, `/assets/` — with a standalone
page carrying the animated logo mark in **~2ms**, which polls `/__ellmgate_dev_ready` and reloads
itself once the real app is available. The `/assets/` exclusion is what lets the mark itself load
during the cold window (measured: 2.6ms, served straight from `static/` with no SSR involved). Measured end-to-end with a browser opening the moment the port accepts: first
paint at **322ms** (was a blank window), real login page at 11.7s. A 60s fallback timer flips
`ready` regardless of what warmup does, so a failed warmup can never strand the holding page.

**2. Self-warmup.** The same plugin fetches `/` and `/login` from `127.0.0.1` on `listening` (tagged
with `x-ellmgate-dev-warmup` so the middleware lets them through), moving the compile off the
developer's first navigation. If you open the browser a few seconds after startup you skip the
holding page entirely and the first request serves in ~10-100ms. `server.warmup` (`clientFiles` /
`ssrFiles`) additionally pre-transforms the root and login modules — on its own it changed nothing,
because `server.warmup` only _transforms_ modules and never executes them, which is why the
self-request is the part that actually removes the stall.

**3. Page loading splash** (`src/app.html` + `src/routes/+layout.svelte`). The Ellmgate mark painted from
inline CSS in `app.html`, covering the window between HTML arrival and hydration (stylesheet, fonts
and the client bundle still loading). It is styled entirely with literal token values because
`app.css` is not guaranteed to have loaded yet.

Both surfaces say **Loading Admin Console…**. The page splash measures browser hydration delay,
not server startup or readiness; it can appear on any full document load outside `/login` and
`/setup` (including their subpaths). Client-side navigation and data fetching do not reset it.
The development holding page waits only for warmup requests to settle or the fallback timer,
so it does not certify successful application readiness either.

Both loading surfaces share one animation: the mark breathes (`scale(1)` → `1.045`) while a soft
highlight sweeps through it. `logo-mark-eg.png` is the raster of `logo-mark-eg.svg`; its alpha is
used as a CSS `mask` on the sweeping band — the highlight therefore travels through the E-mark
silhouette while the underlying `<img>` keeps the cyan and white (or cyan and navy) brand colours. Under
`prefers-reduced-motion` the sweep is dropped entirely for a plain opacity pulse.

- `html[data-booting]` is set by an inline script 250ms after parse — a load that hydrates faster
  than that never reveals the splash, so quick loads do not flash.
- `html[data-booted]` is set in the root layout's `onMount` and fades the splash out; a 15s
  fallback timer in the same inline script sets it too, so a failed hydration cannot leave the
  overlay stranded over the SSR-rendered page.
- The overlay is always `pointer-events: none`, so it can never intercept clicks or interfere with
  Playwright runs.

## Environment Variables

### Required

| Variable            | Description                                                                             |
| ------------------- | --------------------------------------------------------------------------------------- |
| `DATABASE_URL`      | PostgreSQL connection string                                                            |
| `REDIS_URL`         | Redis connection string (sessions)                                                      |
| `ENCRYPTION_KEY`    | AES-256-GCM key for secrets at rest (64-char hex). Generate with `openssl rand -hex 32` |
| `ADMIN_CONSOLE_URL` | Public URL for OAuth redirects (e.g., `https://admin.yourdomain.com`)                   |

### First-run setup

| Variable            | Description                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_SETUP_TOKEN` | Optional, 32 to 256 characters. Presets the one-time setup code for automated deployments instead of the generated code in the log |

On first boot, while no owner exists, the console generates a one-time setup code (at least 128 bits from a CSPRNG), stores only its hash and prints it once to the console log on a line that starts with `First-run setup code:`. `POST /api/v1/setup` requires the code: it is compared in constant time, rate limited and audited, stops working once setup completes, and a restart before setup replaces it. Loopback requests are not exempt. The `/setup` page asks for the code and tells the operator to run `docker logs <console>`.

### Enterprise SSO (optional)

| Variable            | Description                                                                        |
| ------------------- | ---------------------------------------------------------------------------------- |
| `SSO_PROVIDER`      | One of `entra`, `google`, `okta`, `auth0`, `keycloak`, `oidc`                      |
| `SSO_CLIENT_ID`     | OIDC client ID                                                                     |
| `SSO_CLIENT_SECRET` | OIDC client secret                                                                 |
| `SSO_TENANT_ID`     | Tenant/directory ID (Entra) or org slug (Okta/Auth0); ignored for generic OIDC     |
| `SSO_DISCOVERY_URL` | OIDC discovery document URL (optional override; auto-derived from provider+tenant) |

These only bootstrap the Identity Provider page and take effect with an Enterprise licence.

### Content Security Policy and model output

The console's CSP (`vite.config.ts`) sets `img-src 'self' data: blob:`. Remote images in model-generated Markdown (the console assistant and session transcripts) are never loaded; they render as a link placeholder that shows the image's domain. `data:` and `blob:` images still render.

### TLS / SSL

When `TLS_CERT` and `TLS_KEY` are both set and point to valid files, the server runs HTTPS. Otherwise it falls back to plain HTTP.

| Variable   | Description                                                                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `TLS_CERT` | Path to PEM-encoded server certificate                                                                                                          |
| `TLS_KEY`  | Path to PEM-encoded private key                                                                                                                 |
| `TLS_CA`   | _(Optional)_ Path to company root CA certificate. Loaded into Node's trust store so the server trusts client certs signed by your internal PKI. |

### Deployment Identity

| Variable          | Default      | Description                                                                                                                                                                                                                    |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_NAME`        | _(unset)_    | Prefix for the auto-provisioned tenant (organisation) name, `<APP_NAME> Enterprise`; unset gives `Ellmgate Enterprise` (the Compose files default it to `Ellmgate Admin Console`). Read only when the tenant is first created. |
| `BRANDING_DIR`    | `./branding` | Directory read for the legacy root icon paths. See [Branding Assets](#branding-assets).                                                                                                                                        |
| `BRANDING_CUSTOM` | _(unset)_    | `1` or `true` makes `BRANDING_DIR` win over the image defaults and skips the startup sync into it.                                                                                                                             |

The console name, description, theme colour and logos are fixed in `src/routes/+layout.server.ts` and are not configurable. Light and dark mode is a per-browser toggle in the sidebar.

### Seed Script

| Variable                 | Description                                                                    |
| ------------------------ | ------------------------------------------------------------------------------ |
| `SEED_USER_OID`          | Your Entra Object ID (Azure Portal > Entra ID > Users > your user > Object ID) |
| `SEED_USER_EMAIL`        | Your email address                                                             |
| `SEED_USER_DISPLAY_NAME` | Your display name                                                              |

## Branding Assets

The `branding/` directory contains the fixed Ellmgate favicon, logos, and OpenGraph images. `bun run sync:branding` mirrors them into `static/assets/branding/`, so they are built into the static bundle and served at `/assets/branding/*`.

```
branding/
  favicon.ico            # 16/32/48 ICO from app-icon-source.svg
  favicon.svg            # Scalable SVG favicon
  apple-touch-icon.png   # 180x180 iOS icon
  logo-light.svg/.png    # Cyan + white E-mark (dark backgrounds)
  logo-dark.svg/.png     # Cyan + navy E-mark (light backgrounds)
  logo-mark-eg.svg/.png  # Compact E-mark (sidebar, boot splash mask)
  logo-mark-collapsed.*  # Collapsed sidebar mark
  full-logo-light.svg    # Mark + Ethnocentric wordmark (dark backgrounds)
  full-logo-dark.svg     # Mark + Ethnocentric wordmark (light backgrounds)
  app-icon-source.svg    # Black rounded square + mark (favicons)
  og-image.png           # 1200x630 OpenGraph share image
  text-logo-*.svg        # Wordmark only (unchanged)
```

Regenerate the E-mark geometry with `bun run scripts/generate-e-mark.ts`, then `bun run sync:branding`.

These assets cannot be overridden per deployment. The static bundle answers every built-in `/assets/branding/*` file before `hooks.server.ts` runs. The hook only reads `BRANDING_DIR` (then the image copy in `branding-default/`) for the legacy root paths `/favicon.ico`, `/favicon.svg` and `/apple-touch-icon.png`, and for an `/assets/branding/*` file name that is not built in. Pages link to the built-in icons, so a mounted directory changes only what a client fetching those root paths directly receives, and only with `BRANDING_CUSTOM=1` (otherwise `server.js` copies the image defaults over it on start and the defaults win whenever `.asset-version` differs).

## Docker Deployment

The supported production install is the repository-root `docker-compose.yml` with the repository-root `.env.example`, which also runs the gateway, search and WebUI. Follow [Install with Docker Compose](https://docs.ellmgate.ai/deploy/docker-compose/).

This folder's `docker-compose.yml` and `docker-compose.swarm.yml` are package-level stacks: the console alone, with PostgreSQL and Redis, and no gateway. They set up the database and Redis the same way as the root stack and reuse its files by path:

- **PostgreSQL** (`pgvector/pgvector:pg17`, pinned by digest) starts as the `postgres` superuser with `POSTGRES_PASSWORD`. On the first start of an empty volume, the root `docker/init-databases.sh` creates the `admin_console` role (not superuser, not `BYPASSRLS`) and database with the `vector` extension. The console connects only as `admin_console`, with `POSTGRES_ADMIN_CONSOLE_PASSWORD` (or `POSTGRES_PASSWORD` when that is unset), and never receives the superuser password. The script also creates the gateway's `gateway` role and `ellmgate_gateway` database, which these stacks leave unused.
- **Redis** (`redis:7-alpine`, pinned by digest) serves TLS only, on port 6380. The console uses `rediss://redis:6380` with `REQUIRE_REDIS_TLS=true` and limits Redis trust to `REDIS_TLS_CA_FILE=/app/certs/deployment-ca.crt`. The Compose files fix these values independently of the development settings in `.env`.
- **Certificates** come from the root `certs/redis` (`redis.crt`, `redis.key`, `ca.crt`) and `certs/trust` (`deployment-ca.crt`) folders, the same files the root stack uses. Create them as in [Create the Redis TLS Certificate](https://docs.ellmgate.ai/deploy/docker-compose/#3-create-the-redis-tls-certificate), or set `HOST_REDIS_CERTS_DIR` and `HOST_TRUST_CERTS_DIR` to other folders. Never point either at the parent `certs` folder.

Neither PostgreSQL nor Redis publishes a host port. The console is published on `PORT` (default 3000).

### Run with Docker Compose

```bash
cp .env.example .env
chmod 600 .env
```

Set the values marked REQUIRED for this folder's Compose files: `DOCKER_TAG` (the release version, there is no default), `POSTGRES_PASSWORD` and `ENCRYPTION_KEY`. Set `POSTGRES_ADMIN_CONSOLE_PASSWORD` too, so the console's role has its own password, and `SECURE_COOKIES=false` only for a local trial over plain HTTP. Generate each secret with `openssl rand -hex 32`. Then:

```bash
docker compose up -d
docker compose ps
docker compose logs admin-console | grep "First-run setup code"
```

Wait until `admin-console` shows as healthy, then open `/setup` with the code. `docker compose down -v` removes the containers and the `pgdata` and `redisdata` volumes.

The default `BODY_SIZE_LIMIT` here is `524288000`, because managed LSP artefact uploads exceed the adapter-node default of 512 KB. The `tui-download` service is in the `tools` profile and runs only on demand: `docker compose --profile tools run tui-download`.

### Run on Docker Swarm

`docker-compose.swarm.yml` runs two console replicas and delivers the files a bind mount would give the plain stack as Swarm objects: `docker/init-databases.sh`, `redis.crt`, `ca.crt` and `deployment-ca.crt` as configs, and `redis.key` as a secret readable only by the Redis user (uid 999). Paths are relative to this folder. `docker stack deploy` does not read `.env`, so load it into the shell first:

```bash
set -a; . ./.env; set +a
docker stack deploy -c docker-compose.swarm.yml ellmgate-console
```

Swarm configs and secrets cannot be changed in place. To renew the Redis certificate, deploy under new config and secret names. The Swarm file mounts only `deployment-ca.crt` in `/app/certs`, so terminate TLS for the console in a proxy or load balancer in front of it.

### Build the Image

The image is built in two stages. The build stage runs `bun install --frozen-lockfile` and `vite build`, then installs only the admin console's `dependencies` from `bun.lock` (`bun install --production --frozen-lockfile --linker hoisted --filter @vindcom/admin-console`). The runtime stage copies `build/`, `server.js`, `scripts/`, the migrations and branding, and that `node_modules`, so every runtime package version is locked and covered by `bun audit`.

### Enable HTTPS

With the plain Compose file the console can serve HTTPS itself. Put the certificate, its key and `deployment-ca.crt` in a folder only the console uses, point `HOST_TRUST_CERTS_DIR` at it (it is mounted at `/app/certs`) and add to `.env`:

```env
HOST_TRUST_CERTS_DIR=../../certs/console
TLS_CERT=/app/certs/server.crt
TLS_KEY=/app/certs/server.key
TLS_CA=/app/certs/ca.crt
ADMIN_CONSOLE_URL=https://admin.yourdomain.com
```

`TLS_CA` is optional. Then run `docker compose up -d` again.

When TLS is active, the server adds `Strict-Transport-Security` headers automatically. Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) are always applied.

## Database

### Schema

Table definitions live in `src/schema/*.sql.ts`. For the authoritative list, relationships, and pgvector requirements, see [the Ellmgate documentation](https://docs.ellmgate.ai) (~62 tables including `__migrations`).

Representative tables:

| Table                   | Description                                                   |
| ----------------------- | ------------------------------------------------------------- |
| `tenant`                | Organisation/tenant configuration                             |
| `user`                  | IdP-synced user accounts (auto-provisioned on SSO)            |
| `role`                  | Permission roles mapped to IdP groups                         |
| `policy`                | Tool-access and model-usage policies                          |
| `tool_permission`       | Granular tool permissions per role                            |
| `llm_config`            | Allowed AI models and provider config (AES-256-GCM encrypted) |
| `audit_trail`           | Immutable log of all admin actions (HMAC-signed)              |
| `agent_registration`    | Connected agent instances and heartbeats                      |
| `agent_persona`         | AI persona/role configurations                                |
| `mcp_server`            | MCP server definitions (local/remote/SSE)                     |
| `managed_skill`         | Custom skill definitions (SKILL.md)                           |
| `declarative_plugin`    | Declarative plugins (YAML manifest, allowed hosts, secrets)   |
| `managed_command`       | Custom slash command definitions                              |
| `managed_config_list`   | Key-value config lists (instructions, etc.)                   |
| `security_config`       | Security scanning policies                                    |
| `doc_provider`          | Documentation providers (Confluence, Notion, SharePoint)      |
| `web_search_policy`     | Web search allowlist/blocklist                                |
| `token_limit`           | Usage limits (tokens/cost, daily/monthly, per-role)           |
| `token_usage_event`     | Event-level token usage tracking                              |
| `token_usage_daily`     | Aggregated daily usage                                        |
| `enrollment_token`      | Enrolment tokens (sealed derived key only)                    |
| `enrollment_activation` | Device activations bound to a key                             |
| `memory_config`         | Context and sessions policy (compaction, retention)           |
| `shared_session`        | Exported session bundles for sharing                          |
| `system_version`        | Application version tracking                                  |

### Commands

```bash
bun run db:drift      # Check src/schema against the migrated database (local test DATABASE_URL)
bun run db:migrate    # Apply pending migrations
bun run db:studio     # Open Drizzle Studio GUI
bun run db:seed       # Seed initial tenant, user, roles, policies
```

To change the schema, add a hand-written SQL migration and mirror it in `src/schema/`: see
[Authoring a migration](https://docs.ellmgate.ai).
There is no `db:push`; it would have dropped the RLS policies and CHECK constraints that only the
migrations declare.

## API Endpoints

All API routes are under `/api/v1/` and require a Bearer token (obtained via the Entra OAuth flow).

| Method                    | Path                                                                                                                            | Description                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET                       | `/health`                                                                                                                       | Health check (no auth)                                                                                                                                                                                                                                                                                                                                                            |
| GET                       | `/ready`                                                                                                                        | Readiness check (no auth)                                                                                                                                                                                                                                                                                                                                                         |
| POST                      | `/api/v1/auth/token`                                                                                                            | Exchange authorization code for access token                                                                                                                                                                                                                                                                                                                                      |
| **Agent Communication**   |                                                                                                                                 |                                                                                                                                                                                                                                                                                                                                                                                   |
| POST                      | `/api/v1/device/enrollments`                                                                                                    | Redeem a token proof and bind a device key                                                                                                                                                                                                                                                                                                                                        |
| POST                      | `/api/v1/device/unenrollments`                                                                                                  | Unenrol with a device-key proof                                                                                                                                                                                                                                                                                                                                                   |
| POST                      | `/api/v1/device/bootstrap`                                                                                                      | Full config at startup (signed, auto-provisions user)                                                                                                                                                                                                                                                                                                                             |
| GET                       | `/api/v1/device/config`                                                                                                         | Config update (ETag-based polling)                                                                                                                                                                                                                                                                                                                                                |
| GET                       | `/api/v1/device/events`                                                                                                         | SSE stream for real-time config push                                                                                                                                                                                                                                                                                                                                              |
| POST                      | `/api/v1/device/heartbeats`                                                                                                     | Agent presence + usage reporting                                                                                                                                                                                                                                                                                                                                                  |
| DELETE                    | `/api/v1/device/registrations/{hostname}`                                                                                       | Agent removal on sign-out (204)                                                                                                                                                                                                                                                                                                                                                   |
| **Admin CRUD**            |                                                                                                                                 |                                                                                                                                                                                                                                                                                                                                                                                   |
| CRUD                      | `/api/v1/models`                                                                                                                | LLM provider and model configuration                                                                                                                                                                                                                                                                                                                                              |
| CRUD                      | `/api/v1/roles`                                                                                                                 | RBAC role management                                                                                                                                                                                                                                                                                                                                                              |
| CRUD                      | `/api/v1/policies`                                                                                                              | Permission policy rules                                                                                                                                                                                                                                                                                                                                                           |
| CRUD                      | `/api/v1/personas`                                                                                                              | AI persona configuration                                                                                                                                                                                                                                                                                                                                                          |
| CRUD                      | `/api/v1/mcp-servers`                                                                                                           | MCP server registry                                                                                                                                                                                                                                                                                                                                                               |
| CRUD                      | `/api/v1/skills`                                                                                                                | Custom skill definitions                                                                                                                                                                                                                                                                                                                                                          |
| CRUD                      | `/api/v1/declarative-plugins`                                                                                                   | Declarative plugin management                                                                                                                                                                                                                                                                                                                                                     |
| CRUD                      | `/api/v1/commands`                                                                                                              | Custom slash commands                                                                                                                                                                                                                                                                                                                                                             |
| CRUD                      | `/api/v1/doc-providers`                                                                                                         | Documentation providers                                                                                                                                                                                                                                                                                                                                                           |
| CRUD                      | `/api/v1/token-limits`                                                                                                          | Usage limit definitions                                                                                                                                                                                                                                                                                                                                                           |
| CRUD                      | `/api/v1/enrollments`                                                                                                           | Enrollment tokens                                                                                                                                                                                                                                                                                                                                                                 |
| GET/POST                  | `/api/v1/enrollment-activations`, `/api/v1/enrollment-activation-revocations`, `/api/v1/enrollment-activations/[id]/revocation` | Enrolled devices and revocation (single, selected, per token, all with owner step-up)                                                                                                                                                                                                                                                                                             |
| GET                       | `/internal/v1/gateway/enrollment-revocations`                                                                                   | Signed revocation feed for the gateway (service token)                                                                                                                                                                                                                                                                                                                            |
| CRUD                      | `/api/v1/sessions`                                                                                                              | Shared session bundles                                                                                                                                                                                                                                                                                                                                                            |
| **Configuration**         |                                                                                                                                 |                                                                                                                                                                                                                                                                                                                                                                                   |
| PUT                       | `/api/v1/tenant`                                                                                                                | Update tenant settings                                                                                                                                                                                                                                                                                                                                                            |
| PUT                       | `/api/v1/security-config`                                                                                                       | Update security scanning                                                                                                                                                                                                                                                                                                                                                          |
| PUT                       | `/api/v1/web-search`                                                                                                            | Update web search policy; requires `If-Match` with the `ETag` from GET (`428` without, `412` when stale)                                                                                                                                                                                                                                                                          |
| PUT                       | `/api/v1/memory`                                                                                                                | Update context and sessions policy                                                                                                                                                                                                                                                                                                                                                |
| **Monitoring**            |                                                                                                                                 |                                                                                                                                                                                                                                                                                                                                                                                   |
| GET                       | `/api/v1/usage`                                                                                                                 | Token usage analytics                                                                                                                                                                                                                                                                                                                                                             |
| GET                       | `/api/v1/agents`                                                                                                                | Registered agents                                                                                                                                                                                                                                                                                                                                                                 |
| GET                       | `/api/v1/audit-trail`                                                                                                           | Audit log (HMAC-signed)                                                                                                                                                                                                                                                                                                                                                           |
| **Entitlement / Licence** |                                                                                                                                 |                                                                                                                                                                                                                                                                                                                                                                                   |
| GET                       | `/internal/v1/gateway/license`                                                                                                  | Gateway service-token auth (`requireGatewayService`). Returns `{data: {status, enforced, licensed, tier, expiresAt, entitlementToken, auditTrail}}`. `licensed` is true only when the tenant is activated with a `community` or `enterprise` tier and the status is `active` or `grace_period`; the gateway is fail-closed and denies unless `licensed` is true                   |
| GET                       | `/api/v1/admin/settings/deployment-keys`                                                                                        | Admin role. Lists the tenant deployment public keys fetched from the activation server                                                                                                                                                                                                                                                                                            |

## Entitlement Token Broker

The admin console is the only client of the activation server. Agents and the gateway never authenticate to it. The internal Gateway licence endpoint returns a boolean `licensed` signal that is the gateway's authoritative, fail-closed gate, and the gateway denies unless `licensed` is true. The gateway also receives the signed entitlement token (EGT) from the same endpoint and, when a deployment public key is pinned, trusts it as defence in depth solely through its Ed25519 signature against that key.

**Service-to-service routes.** Routes the gateway calls live under `/internal/v1/gateway/*` and Enterprise extension service routes reach the generic mount under `/internal/v1/` (`src/routes/internal/v1/`). They are never under `/api/v1`, so public ingress can drop `/internal/` whole. The hook treats `/internal/` like `/api/`: the address and per-principal rate limits apply, encoded path delimiters are refused, unsafe methods carrying a browser session cookie need the CSRF token, responses are `no-store`, and every error goes through the house envelope (`isInternalPath`, `src/lib/server/request-path.ts`; `usesHouseErrors`, `src/lib/server/error-envelope-http.ts`). Bearer auto-provisioning never runs there. Each handler parses its body with the shared strict Zod schema from `@vindcom/platform-core/internal-api/*`, and `src/routes/internal/v1/route-catalogue.test.ts` fails when the handlers and `ConsoleGatewayContract` disagree. The console's own calls to the gateway build their URLs from the same catalogue (`InternalRoute.urlFor`): `src/lib/server/mcp-credential-purge.ts`, `src/lib/server/web-search-health.ts` and the Enterprise observability gateway client.

Enterprise extensions that need the same signed token (Enterprise Edition) are served through the generic internal mount `src/routes/internal/v1/[...enterpriseInternal]/+server.ts`: the Enterprise module claims its own internal path, authenticates its own service credential and builds the reply with the console host (`licenceEntitlement`, `internalJson`). Community answers 404 for every path no installed extension claims.

The console withholds configuration from unlicensed agents: when the tenant is not licensed, it does not hand out the gateway URL, the approved-model list or credential keys, and the agent heartbeat reports `blocked`.

`#lib/server/entitlement-token-cache.ts` holds an in-memory cache of signed tokens keyed by tenant, and each cached token, cached refusal and in-flight refresh belongs to one licence revision. On every licence request the broker reads the stored licence and its revision from the database (`getEffectiveLicenseState`, `#lib/server/license-enforcement.ts`; `licenseRevision`, `#lib/server/license-revision.ts`). The revision changes with every stored licence change (activation, deactivation, tier, status, features, expiry, grace period, tenant API key) and when the licence passes its expiry or the end of its grace period, so after any change every console instance fetches a new token on its next call and never serves the previous licence's token, even if the activation server is down. A licence that is not usable gets no token and its cached token is dropped (`forgetEntitlementToken`). For an unchanged revision the broker returns a fresh cached token without a network call, or refreshes it within `REFRESH_SKEW_MS` (120000 ms) of expiry by POSTing to the activation server at `/api/v1/entitlement/token` with the tenant API key. The cache is fail-soft but never serves an expired token: on any missing access, non-OK response, parse failure (the body is read up to 64 KiB) or thrown error it returns the previously cached token only while it is still unexpired, otherwise `null`, and never throws. A token that has already expired when it arrives is not cached. Concurrent requests for the same tenant and revision share one refresh (an in-process single flight per console replica); a 401 or 403 from the activation server drops the cached token and is remembered for 60 seconds for that revision (`ENTITLEMENT_DENIAL_CACHE_MS`), and a 403 also re-reads and stores the licence status from the activation server, once for each revision (`syncStoredLicenceStatus`, `#lib/server/license-sync.ts`). Every licence write also publishes a `license` config change to agents (`#lib/server/license-change.ts`). Timing: [When a licence change takes effect](https://docs.ellmgate.ai). It then hands the token to the gateway via the internal licence endpoint.

`#lib/server/entitlement-token.ts` defines the Zod schemas: `SignedEntitlementTokenSchema` (the `payload`, `signature`, and `kid` of the signed token) and `EntitlementTokenResponseSchema` (the activation server response carrying `token` and `expiresAt`).

## Testing

```bash
bun run test                                   # Run all tests, each file in its own module registry
bun test --isolate src/lib/server/foo          # Run a subset with the same isolation
bun test src/lib/server/foo.test.ts            # A single file needs no flag
bun test --isolate --watch                     # Watch mode
```

Tests use Bun's built-in test runner. Many test files replace modules with `mock.module()`, and Bun cannot undo a module mock (`mock.restore()` only restores spies), so test files must not share a module registry. `bun run test` passes `--isolate`, which gives every file a fresh registry. The preload (`src/test-setup.ts`) enforces this through `src/test-isolation-guard.ts`: a run that executes a second file in the same registry fails with a message naming `bun run test`, instead of silently leaking the first file's mocks into the second.

When the guard fails a file, that file's `beforeEach` setup does not run but its `afterEach` teardown still does. Teardown must therefore never delete a path that setup may not have assigned. On Windows, Bun 1.4.3 treats `rm("", { recursive: true })` as the working directory and empties it; one non-isolated run from `packages/admin-console` deleted the whole package this way (`.env` and `node_modules` included). Tests create and delete scratch directories only through `@vindcom/platform-core/testing/scratch-dir`:

- `createScratchDir(prefix)` / `createScratchDirSync(prefix)` make a directory directly under the OS temp directory and write a marker file holding a random token.
- `removeScratchDir(dir)` / `removeScratchDirSync(dir)` do nothing for `undefined` or an already-removed directory. They refuse an empty, relative or non-temp path, the temp directory itself, a nested path, a symlink, a directory whose marker is missing or holds a different token, and any directory that contains the working directory or the helper itself.

`src/no-raw-recursive-remove.guard.test.ts` runs the platform-core AST scanner over this package and fails on any recursive or non-literal-options `rm`/`rmSync`/`rmdir`/`rmdirSync` call (aliases included) and any `exec*`/`spawn*`/`$` command string containing a recursive `rm`, `Remove-Item -Recurse` or `rd /s`; the threat-feed worker bundle cleanup in `src/lib/server/web-threat-feeds/pack-runner.ts` is the only exclusion. `src/test-isolation-guard.test.ts` runs a non-isolated two-file run in a scratch workspace and checks the workspace survives a file whose setup the guard skipped. The same rule applies repo-wide; see "Deleting directories in tests and scripts" in `DEVELOPMENT.md`.

### Test clock

Controls that depend on the time read it through `now()` / `nowMs()` from `@vindcom/admin-console-core/clock` (or `sqlNow()` from `@vindcom/admin-console-core/sql-clock` inside SQL), never `Date.now()` or the database `now()`. Under `vite dev` only, the console adds the whole milliseconds held in the file named by `ELLMGATE_TEST_CLOCK_OFFSET_FILE` to the system clock, read on every call, so the control conformance harness can move time forward. `vite build` folds the gate (`scripts/vite-test-clock-gate.ts`) to a constant and removes the offset code, so a production build or image ignores the variable; `scripts/vite-test-clock-gate.test.ts` proves it. Outside the bundle the gate opens only for an own `globalThis` property holding exactly `true` (`testBuildGateOpenedHere` in `@vindcom/admin-console-core/test-build-gate`), which the plugin sets in the `vite dev` process, so prototype pollution cannot open it in the scripts the image runs with Bun. Tests move the clock with `startTestClock()` from `@vindcom/admin-console-core/clock.test-support` (`setOffset(ms)`, then `restore()`). File format, what moves and what does not: [Console test clock](https://docs.ellmgate.ai).

### Production build and Playwright targets

`src/security/built-server-headers.postgres.test.ts` builds the console and runs the real `server.js` under Bun against a scratch database and Redis. It needs a local throwaway Postgres `DATABASE_URL` whose database name contains `test` and a local `REDIS_URL` (default `redis://127.0.0.1:6379`), and skips without them. See [the architecture page](https://docs.ellmgate.ai) for what it asserts.

Playwright runs against the dev server by default. `PLAYWRIGHT_TARGET=build` runs `bun run build && bun server.js` instead, with `NODE_ENV=production`, so the suite exercises the adapter-node output that ships in the image. adapter-node 6 has no `ORIGIN` variable, so the build target sets `PROTOCOL_HEADER=x-forwarded-proto` and the browser sends `X-Forwarded-Proto` for the base URL's scheme, the way a TLS-terminating proxy would; without it SvelteKit assumes `https` and refuses the plain-HTTP form actions as cross-site:

```bash
bun run test:e2e:scratch                                          # dev server
PLAYWRIGHT_TARGET=build bun run test:e2e:scratch                  # production build
PLAYWRIGHT_TARGET=build bun run test:e2e:scratch -- e2e/security-session-cookies.e2e.ts
```

The console refuses a `SUPERUSER` or `BYPASSRLS` database role at boot, so `DATABASE_URL` must use an application role that owns the scratch database (create the `vector` extension as a superuser first). The production build refuses `E2E_WIKI_FIXTURE=1`, so the build target leaves it unset and the specs that need the wiki fixture skip with "E2E wiki fixture endpoint unavailable". Outside CI the dev target reuses a console already listening on the port; the build target and CI start their own unless `PLAYWRIGHT_REUSE_SERVER=1` is set, which makes Playwright use a console started beforehand (the web access job in `admin-console-db-tests.yml` starts one to mint its fixture session first).

Use a separate disposable account for `E2E_LOCAL_EMAIL` and `E2E_LOCAL_PASSWORD` when running `e2e/app-sign-in-challenge.e2e.ts` alongside the browser suite. That test deliberately replays a used code. `src/lib/server/authorization-code-replay.ts` revokes the account's credentials, including its browser sessions. Reusing the owner from `e2e/global-setup.ts` signs the remaining tests out.

For controls rendered before Svelte has attached its handlers, use `openHydrated` from `e2e/helpers/navigation.ts`. It waits for the marker set by `src/routes/+layout.svelte`. For a panel that loads data after mounting, assert that the expected data appears before interacting. The Enterprise Evaluations journey waits for the regression suite and selects the model inside the schedule form.

## Community and Enterprise editions

The console builds, typechecks, tests and runs with `ee/` deleted. Enterprise capabilities are reached
only through the loaders in `src/lib/server/enterprise/loaders/` (re-exported by
`src/lib/server/enterprise-loader.ts`), which import Enterprise packages dynamically and turn any
failure into `EnterpriseEditionRequired` (403 `license_required`, no paths in the message).

| Capability                                                                | Package                                         | Loader                                                                                    | Without the package                                                                                                                 |
| ------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| External-IdP SSO, scanner suite, observability engines | `@vindcom/enterprise-core-ee`                   | `loadEnterpriseOidcLogin`, `loadEnterpriseScanners`, `load*Engine` | 403 or the Community fallback the caller already has                                                                                |
| Enterprise extension pages, APIs, internal routes and startup tasks       | `@vindcom/admin-console-enterprise/console-extensions` | `loadConsoleExtensions`, `loadOptionalConsoleExtensions`, `assertConsoleExtensionsEnv` | Enterprise navigation paths render the Enterprise edition card labelled from the licence catalogue; other unclaimed paths 404; no startup task runs |
| Gateway request log (ingest and Gateway Ops views)                        | `@vindcom/gateway-request-log/console`          | `loadGatewayRequestLog`                                                                   | ingest and summary API 403; `/gateway-ops` answers 403 with the Enterprise edition card labelled Gateway Ops                        |
| Evaluations (suites, runs, schedules, gateway run routes)                 | `@vindcom/admin-console-enterprise/evaluations` | `loadEvaluations`                                                                         | every `/api/v1/evals/**`, `/api/v1/eval-config` and internal eval route 403 after the licence check; no scheduler or default suites |

- **Types.** The console never imports Enterprise types. Loaders and pages use the contracts in
  `@vindcom/platform-core/enterprise-contracts/*`; `src/enterprise-modules.d.ts` binds each Enterprise
  specifier to its contract, and each Enterprise module declares that it `satisfies` the contract.
- **Build.** `optionalEnterprisePluginFromEditions` (`@ellmgate-ai/util/vite-optional-enterprise`,
  registered in `vite.config.ts`) reads the npm packages from the root `editions.json`. A package that
  cannot be resolved becomes a virtual module whose evaluation throws, so the loader rejects at
  request time. Enterprise builds bundle the real modules; nothing is marked external.
- **Resolution.** The console's `package.json` lists no Enterprise package. Enterprise packages are
  declared by the workspace root `package.json` (and so linked into the root `node_modules`), which
  the Community export strips along with every other `editions.json` npm name. Enterprise packages
  that need console tables or helpers declare `@vindcom/admin-console` themselves and use its exports
  (`./schema`, `./test-support/*`).
- **Guard.** `src/lib/server/edition-boundary.test.ts` fails if any file outside the loader directory
  imports an `editions.json` package, if a loader imports one statically, or if a loaded specifier has
  no ambient declaration.
- **Enterprise tests.** Tests that need Enterprise packages live outside the console:
  `@vindcom/admin-console-enterprise`, `@vindcom/gateway-request-log` and
  `@vindcom/admin-console-ee-tests` (run with `bun test --isolate` and `ADMIN_CONSOLE_DOTENV_DISABLED=1`).
  Enterprise Playwright specs live in `@vindcom/admin-console-ee-tests` and run with
  `bun --cwd `@vindcom/admin-console-ee-tests` run test:e2e`; that config starts the console dev server from
  this package with `E2E_WIKI_FIXTURE=1` and reuses `e2e/global-setup.ts` and the
  `./test-support/e2e-auth` helpers.

## Project Structure

```
packages/admin-console/
├── branding/              # Default favicon, logos, OG images
├── migrations/            # Drizzle SQL migrations
├── scripts/
│   ├── seed.ts            # Database seeder
│   └── dev-api.ts         # Standalone Hono dev server
├── src/
│   ├── api/
│   │   ├── routes/        # Hono API route handlers
│   │   ├── middleware/     # Auth middleware
│   │   └── index.ts       # Hono app instance
│   ├── db/
│   │   └── index.ts       # Drizzle client + connection
│   ├── schema/            # Drizzle table definitions (*.sql.ts)
│   ├── routes/            # SvelteKit pages (29 UI pages)
│   │   ├── +layout.server.ts   # Fixed console identity, session and licence data
│   │   ├── +layout.svelte      # App shell, sidebar, auth gate
│   │   ├── login/              # OIDC/Entra login
│   │   ├── auth/callback/      # OAuth callback
│   │   ├── users/              # User management
│   │   ├── roles/              # Role builder (with effort policy)
│   │   ├── policies/           # Policy builder
│   │   ├── models/             # Model catalog
│   │   ├── personas/           # AI persona configuration
│   │   ├── mcp-servers/        # MCP server registry
│   │   ├── skills/             # Custom skill definitions
│   │   ├── plugins/            # Custom plugin management
│   │   ├── commands/           # Custom slash commands
│   │   ├── security/           # Security scanning config
│   │   ├── web-search/         # Web search policy
│   │   ├── memory/             # Context management
│   │   ├── sessions/           # Shared session browser
│   │   ├── agents/             # Agent fleet dashboard
│   │   ├── usage/              # Token usage analytics
│   │   ├── audit-trail/        # Audit log (HMAC-signed)
│   │   ├── downloads/          # Enrollment tokens and binaries
│   │   ├── license/            # License activation
│   │   └── settings/           # Tenant configuration
│   ├── hooks.server.ts    # Request routing (API, branding, SvelteKit)
│   └── app.html           # HTML shell with favicon links
├── test/                  # Test files
├── server.js              # Production TLS server wrapper
├── Dockerfile             # Multi-stage build
├── docker-compose.yml     # Package-level stack: console, PostgreSQL, TLS Redis
├── docker-compose.swarm.yml # The same stack for Docker Swarm
├── drizzle.config.ts      # Drizzle Kit configuration
└── vite.config.ts         # Vite plugins and SvelteKit options (adapter-node, CSP)
```
