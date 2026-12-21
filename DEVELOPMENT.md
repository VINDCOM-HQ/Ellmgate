# Ellmgate Developer Guide

The contributor reference for the Ellmgate monorepo: tools, layout, per-package commands, database migrations, tests and code style.

To run Ellmgate on your own machine from a clone, step by step, follow **[Run from Source](https://docs.ellmgate.ai/build/run-from-source/)** in the documentation. It has the exact commands for Windows, macOS and Linux, from PostgreSQL and Redis to the first owner account, the gateway, device enrolment and every client. This guide covers the same commands from a contributor's point of view and stays consistent with it.

---

## Prerequisites

| Requirement          | Version | Purpose                                                                                                                                           |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Git**              | 2.x+    | Source control. On Windows, Git for Windows with its `bin` folder on `PATH`: the development scripts run `sh`                                     |
| **Bun**              | 1.4.3   | Package manager and runtime (pinned in `packageManager` in `package.json`)                                                                        |
| **Rust toolchain**   | 1.93    | The engine, TUI, gateway, desktop backend and platform crates. `rust-toolchain.toml` pins it for the engine and the TUI; make it your default too |
| **PostgreSQL**       | 15+     | Admin console and gateway databases. The Compose file uses PostgreSQL 17 with pgvector; Community Edition does not need pgvector                  |
| **Redis**            | 7       | Console sessions, gateway rate limits and caches                                                                                                  |
| **Docker or Podman** | Current | Optional: PostgreSQL and Redis in containers, the server images, the Linux packages and the control conformance stack                             |
| **Node.js**          | 22      | The VS Code extension only (its esbuild build runs under Node)                                                                                    |

Platform build tools: Visual Studio 2022 Build Tools with the C++ workload on Windows, the Xcode command-line tools on macOS (`xcode-select --install`), and on Debian and Ubuntu `build-essential pkg-config libdbus-1-dev bubblewrap`, plus `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev` for the Desktop app. [Run from Source](https://docs.ellmgate.ai/build/run-from-source/#1-install-the-tools) has the install commands.

---

## 1. Clone the repository

```bash
git clone https://github.com/VINDCOM-HQ/ellmgate.git
cd ellmgate
```

This repository has one branch, `main`, which carries each release. To contribute a change, fork the repository and follow [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## 2. Install Bun

Bun is the package manager and runtime for the entire monorepo. The required version is pinned in `package.json` (`"packageManager": "bun@1.4.3"`).

Install it with the method on the official [Bun installation page](https://bun.com/docs/installation), and pin the version instead of taking whatever is latest.

### macOS / Linux

Download the official installer, review it, then run it with the pinned version:

```bash
curl -fsSLo bun-install.sh https://bun.sh/install
bash bun-install.sh bun-v1.4.3
```

### Windows

```powershell
winget install --exact --id Oven-sh.Bun --version 1.4.3
```

### Existing installs

`bun upgrade` always moves to the newest release. To change an existing install to the pinned version, run the pinned install command above again.

### Verify

```bash
bun --version
# Should output 1.4.3
```

> **Tip:** If you use a version manager like `mise` or `proto`, Bun is supported natively.

---

## 3. Install dependencies

From the repository root:

```bash
bun install
```

This installs all dependencies for every package in the monorepo workspace. Bun uses a single `bun.lock` file and resolves internal packages via `workspace:*` protocol.

> **Note:** The root `bunfig.toml` enforces `exact = true` for deterministic installs and holds back releases younger than 14 days (`minimumReleaseAge`). No third-party release younger than 14 days is taken unless it fixes a zero-day.

### Example env files

Each example file lists the settings its service reads. A setting is required only where its comment says **REQUIRED**; every other setting falls back to the default its comment states. No example file holds a real secret.

| File                                  | Used by                                                                                  | What it lists                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.env.example`                        | `docker-compose.yml`, copied to `.env`                                                   | Every variable the Compose file reads. `scripts/community/compose-env-drift.test.ts` fails if the two differ.                                                                                                                                                                                                                                                                  |
| `.env.release.example`                | `docker-compose.release.yml` through `scripts/compose-release.sh`                        | `DOCKER_TAG` and the digest-pinned image references, on top of `.env`                                                                                                                                                                                                                                                                                                          |
| `packages/admin-console/.env.example` | `bun run dev`, and the package's own `docker-compose.yml` and `docker-compose.swarm.yml` | The Community Admin Console settings except `HOST`, `NODE_ENV`, `ADMIN_CONSOLE_VERSION`, `ACTIVATION_SERVER_URL` and the gateway database settings, plus the package Compose settings (`POSTGRES_PASSWORD`, `POSTGRES_ADMIN_CONSOLE_PASSWORD`, `PORT` as the published host port, `DOCKER_IMAGE`, `DOCKER_TAG`, `HOST_REDIS_CERTS_DIR`, `HOST_TRUST_CERTS_DIR`, `TUI_VERSION`) |
| `packages/gateway/.env.example`       | `cargo run` in `packages/gateway`, copied to `.env`                                      | Every Community gateway setting, and the Enterprise log shipping settings, marked as such. The values are for a deployment; a local gateway needs the changes in [Option A](#option-a-development-server-recommended-for-development), step 2                                                                                                                                  |
| `packages/webui/.env.example`         | `bun run dev:webui` and `vite build`, copied to `.env.local`                             | The WebUI container settings and the build-time branding arguments, plus `VITE_ELLMGATE_ALLOW_LOCAL_HTTP`, which only the Vite dev server honours                                                                                                                                                                                                                              |
| `packages/ellmgate-tui/.env.example`  | Debug builds of the TUI and the engine it starts                                         | Development-only settings. Release builds read none of them.                                                                                                                                                                                                                                                                                                                   |
| `packages/desktop/.env.example`       | `bun run dev:desktop`, copied to `.env`                                                  | Development-only settings for the debug app and engine. Release builds never read the file. The Desktop UI reads no `VITE_*` variable.                                                                                                                                                                                                                                         |
| `sdks/vscode/.env.example`            | `bun run dev:host` in `sdks/vscode`, copied to `.env`                                    | The development switches the Extension Development Host and its debug engine need. A release VSIX never contains or reads the file.                                                                                                                                                                                                                                            |

The Compose files under `packages/admin-console` run the console alone, without the gateway, and are not the supported install. They set up PostgreSQL and Redis the way the root Compose file does: `docker/init-databases.sh` creates the `admin_console` role the console connects as, and Redis serves TLS only, from the root `certs/redis` and `certs/trust` folders. They always set `REDIS_URL=rediss://redis:6380`, `REQUIRE_REDIS_TLS=true` and `NODE_EXTRA_CA_CERTS=/app/certs/deployment-ca.crt`, so the `bun run dev` values of those settings in the same `.env` do not reach the container. `POSTGRES_PASSWORD` there is the password of the PostgreSQL superuser, which only the init script uses. The Swarm file delivers the init script and certificates as Swarm configs and the Redis key as a Swarm secret.

`ADMIN_CONSOLE_STARTUP_SKIP_DEPS` is read only by the development start script.

---

## 4. Monorepo structure

Ellmgate uses **Bun workspaces** with **Turborepo** for task orchestration. The repo is polyglot. Most code is TypeScript, but the desktop app, gateway, and sandbox components are Rust.

```
ellmgate/
├── packages/
│   # ─── Agent runtime ─────────────────────────────────────────
│   ├── ellmgate-engine/     # Agent engine sidecar (Rust): sessions, tools, permissions, MCP, provisioning
│   ├── ellmgate-tui/        # Terminal client (Rust + Ratatui)
│   ├── enterprise-core/     # Shared schemas, OIDC, crypto, audit
│   ├── platform-core/       # Shared TypeScript: schemas, credential keystore, enrolment client, policy helpers
│   ├── sandbox-netproxy/    # Allowlist HTTP/SOCKS5 proxy (Rust)
│   ├── sandbox-win/         # Windows AppContainer / restricted token (Rust)
│   │
│   # ─── Control plane ─────────────────────────────────────────
│   ├── admin-console/       # Admin dashboard (SvelteKit + Drizzle + Postgres + Redis)
│   ├── admin-console-core/  # Shared Postgres pool + tenant-RLS kernel (console + worker)
│   ├── gateway/             # LLM gateway (Rust + Axum): auth, quota, budgets, MCP, usage
│   │
│   # ─── Surfaces ──────────────────────────────────────────────
│   ├── desktop/             # Native desktop app (Tauri v2)
│   ├── webui/               # Browser chat UI (Vite + SolidJS, gateway-only)
│   ├── webdocs/             # Customer docs site (Astro + Starlight, `@ellmgate-ai/webdocs`)
│   ├── website/             # Marketing site (Astro)
│   │
│   # ─── Shared libraries ──────────────────────────────────────
│   ├── sdk/                 # TypeScript SDK: generated from OpenAPI
│   ├── web-categories/      # Web category data and pack builder
│   ├── web-category-pack/   # Web category pack reader (Rust)
│   ├── desktop-oidc/        # Desktop OIDC sign-in (Rust)
│   ├── keychain-helper/     # OS keystore helper (Rust)
│   ├── local-storage-rs/    # Local storage (Rust)
│   ├── platform-log-rs/     # Unified logging (Rust)
│   ├── safe-remove-rs/      # Guarded file removal (Rust)
│   ├── process-self-rs/     # Own executable path and arguments (Rust)
│   ├── product-version-rs/  # Product version for Rust binaries (release/version.json)
│   ├── enrollment-conformance/ # Device enrolment conformance tests
│   ├── ui/                  # Shared UI components (SolidJS + Kobalte + Tailwind)
│   ├── util/                # Shared utilities (zero-dep helpers)
│   └── script/              # Build &amp; release scripts
├── sdks/
│   └── vscode/              # VS Code extension (^1.94.0)
├── turbo.json               # Turborepo pipeline config
├── bunfig.toml              # Bun configuration
└── package.json             # Root workspace + shared dependency catalogue
```

Internal packages reference each other as `workspace:*` dependencies:

- `@vindcom/enterprise-core`: enterprise OIDC, audit, security scanners and observability engines
- `@vindcom/platform-core`: shared Zod schemas, contracts, credential and crypto helpers, enrolment client
- `@ellmgate-ai/sdk`: generated TypeScript SDK
- `@ellmgate-ai/util`: shared utilities
- `@ellmgate-ai/ui`: shared UI components

---

## 5. Running the TUI (Agent)

The TUI is the primary developer-facing product, a terminal-based AI coding agent.

```bash
bun dev
```

`bun dev` runs `bun run --cwd packages/ellmgate-tui dev`, which works in this order:

1. Its `predev` step (`packages/ellmgate-tui/scripts/predev.ts`) builds the debug engine of the checked-out edition (`packages/ellmgate-engine/scripts/engine-edition.sh`) and the debug network proxy (`packages/sandbox-netproxy`), then copies them into `packages/ellmgate-tui/target/debug` beside the TUI. It prints "Building the Ellmgate engine ... the first build can take several minutes" before it starts. On a fresh clone this first build takes several minutes; after that a run with no source changes is a no-op check.
2. Only then does `scripts/tui-edition.sh run` build and start the TUI: the Enterprise binary (`ellmgate-tui-enterprise`) when the Enterprise packages are present, otherwise the Community binary (`cargo run -p ellmgate-tui`; `bun run --cwd packages/ellmgate-tui dev:community` forces it and runs the same `predev.ts` first).
3. The TUI starts the engine as a sidecar and waits until the engine answers its health check before it shows anything. A debug build waits up to 120 s for a cold engine and prints "Still waiting for the Ellmgate engine to start (N s of up to 120 s)..." every 10 s. If the engine stops or never answers, the TUI says which (stopped, printed nothing, never opened its connection, or never answered its health check) and shows the engine's own last output lines (`packages/ellmgate-tui/crates/ellmgate-tui/src/sidecar_wait.rs`).

The engine must be a debug build: only debug builds honour `ELLMGATE_ADMIN_CONSOLE_URL` and the other development variables in `packages/ellmgate-tui/.env` (copy `packages/ellmgate-tui/.env.example`). Run the engine on its own with `bun run serve:agent` (`http://127.0.0.1:4096`). It runs the TUI package's `serve:agent` script, which starts `cargo run -p ellmgate-engine -- serve` through `scripts/dev-launch.ts`, so the engine reads the same `packages/ellmgate-tui/.env` as the engine the TUI starts, builds with the engine's pinned toolchain, and writes its debug log to the gitignored .logs folder in the TUI package. The engine serves plain HTTP on that TCP port only when that `.env` (or your shell) sets `ELLMGATE_ENV=development`; without it the engine stops with "Engine TCP requires valid ELLMGATE_ENGINE_TLS_CERT_FILE ...". Before, `serve:agent` ran `cargo` straight from the root `package.json`, so no `.env` reached the engine.

To talk to a local console and gateway over plain HTTP, set `ELLMGATE_ENV=development` and `ELLMGATE_ALLOW_LOCAL_HTTP=true` in the package's `.env` (the TUI's, the Desktop's or the VS Code extension's), next to `ELLMGATE_ADMIN_CONSOLE_URL`. Bun loads a package's `.env` only into its own process and does not pass it to native commands run from a `package.json` script, so the TUI (`dev`, `dev:community`, `dev:signed`, `serve:agent`), the Desktop (`dev:app`, through `packages/desktop/scripts/dev-app.ts`) and the VS Code extension (`dev:host`, through `sdks/vscode/script/dev-host.ts`) start `cargo`, `sh`, `tauri` and `code` through `scripts/dev-launch.ts`. The WebUI and the gateway need no launcher: Vite and the gateway read their `.env` files themselves. It reads the package's `.env` itself, lets variables already set in your shell win, and refuses to run outside a package folder. None of this reaches an installed build: the engine reads development variables only in debug builds (`development_env` in `packages/ellmgate-engine/crates/ellmgate-engine/src/config.rs` returns nothing in release), plaintext engine transport needs a debug build and `ELLMGATE_ENV=development` (`development_transport_allowed` in `packages/engine-api-rs/src/launch.rs`), plain HTTP to the gateway is compiled only into debug-profile engines (`ellmgate_local_http_build`, the engine's `build.rs`), and the release Desktop starts its engine with a cleared, fixed environment.

**Enrolling a development device.** The TUI, Desktop and VS Code need the device to be enrolled with the console, in development too, and enrolment needs administrator rights. Create a **Single device** token on the console's **Device enrolment** page. On Windows, build first from a normal shell that is not elevated by running `bun dev` once (it builds the debug engine, proxy and TUI, then quit the TUI when it opens, since it cannot be used until the device is enrolled), so the build folders stay owned by your account. Then open PowerShell with **Run as administrator** (an elevated PowerShell keeps your own profile) only for the enrol command, which reuses that build:

```powershell
bun run --cwd packages/ellmgate-tui dev -- enroll http://localhost:5000 --token-stdin
```

On macOS and Linux an enrolment run with `sudo` belongs to root, and development builds must not run as root, so the device clients need the machine enrolled for every account with `--machine` and the machine policy ([MDM Deployment](https://docs.ellmgate.ai/admin-console/mdm-deployment/)). The WebUI needs no enrolment. A debug engine accepts a plain `http://` console only on a loopback address (`enrollment/client.rs`). See [Run from Source](https://docs.ellmgate.ai/build/run-from-source/#9-enrol-your-development-device).

**One owner builds the dev sidecars.** `scripts/dev-sidecars.ts` is the only code that builds the engine, the network proxy and the terminal client for development. The TUI `predev` step, the Desktop `stage-sidecars` step and the VS Code `bundle-engine` script all call it, so all three use the same cargo command, working folder (and so the same pinned toolchain), target folder and environment, and never invalidate each other's builds. It removes the variables a surrounding cargo or rustup injects (`CARGO_MANIFEST_DIR`, `CARGO_ENCODED_RUSTFLAGS`, `RUSTC`, `RUSTUP_TOOLCHAIN` and the like), builds the host target without `--target`, and copies a sidecar only when the build produced a newer one. The TUI's `build.rs` no longer builds or copies sidecars. It used to run a nested `cargo build` for the engine and proxy, and that build inherited the outer build's environment, including the `INCLUDE` variable the Windows resource compiler sets and the TUI's pinned `RUSTUP_TOOLCHAIN`. Those values changed the fingerprints of `ring`, `libsqlite3-sys`, `tree-sitter` and every crate above them, so `predev` and `build.rs` rebuilt the same crates in turn on every run.

**First run without an admin console.** The TUI asks the engine for the admin console's sign-in settings and turns the engine's refusal code into a message on the screen and, when you quit, on the terminal (`packages/ellmgate-tui/crates/ellmgate-tui/src/startup_guidance.rs`):

| Engine refusal                                                                                       | What the TUI says                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enrolled_device_required` and no console configured                                                 | No admin console is configured; start one (`cd packages/admin-console && bun run dev`), set `ELLMGATE_ADMIN_CONSOLE_URL` in `packages/ellmgate-tui/.env`, and enrol with `bun run --cwd packages/ellmgate-tui dev -- enroll <console-url> --token-stdin` |
| `enrolled_device_required`, enrolment state `unenrolled`, console set                                | This device is not enrolled with that console, and the enrol command                                                                                                                                                                                     |
| enrolment state `mismatch`, or `console_mismatch`, `deployment_mismatch`, `fingerprint_mismatch`     | This device is enrolled with a different admin console; check with `enrollment status`, remove it with `unenroll --yes` (`unenroll --machine --yes` from an administrator shell for a device-wide enrolment), then enrol again                           |
| `sign_in_settings_unverified`, or `enrolled_device_required` while the enrolment state is `enrolled` | The settings do not match this device's enrolment (another console, or one that was reset or replaced), with the same steps                                                                                                                              |
| `console_unavailable`                                                                                | The admin console at that address could not be reached; check it is running and that `.env` points at it                                                                                                                                                 |

Release builds show the same causes with `ellmgate-tui` commands and "ask IT" instead of the `.env`, `bun` and admin console start-up advice, because they never read `.env`.

### Building the TUI binary

```bash
bun run --cwd packages/ellmgate-tui build
```

Its `prebuild` step runs `predev.ts --release`, which builds the release engine and network proxy through `scripts/dev-sidecars.ts` and places them in `packages/ellmgate-tui/target/release`; then `tui-edition.sh build --release` builds the TUI (the Enterprise binary when the Enterprise packages are present, otherwise `cargo build --release -p ellmgate-tui`). `cargo build` or `cargo run` on its own places no engine: run `bun run --cwd packages/ellmgate-tui bundle-engine` first, or a debug TUI says where to get one. To build and package release binaries, see [Engine and TUI](https://docs.ellmgate.ai/build/engine-and-tui/).

---

## 6. Running the Admin Console

The admin console is a SvelteKit application that requires PostgreSQL and Redis. Community Edition needs no identity provider: the console signs people in with local accounts and acts as the OIDC issuer for every client.

### Option A: Development server (recommended for development)

[Run from Source](https://docs.ellmgate.ai/build/run-from-source/) walks through these steps with the Windows, macOS and Linux commands, including PostgreSQL and Redis in containers.

**1. Start PostgreSQL and Redis.** Any PostgreSQL 15 or later and Redis 7 on `localhost`, for example the images the Compose file pins:

```bash
docker run -d --name ellmgate-dev-postgres -e POSTGRES_PASSWORD=<postgres password> -p 127.0.0.1:5432:5432 -v ellmgate-dev-pgdata:/var/lib/postgresql/data docker.io/pgvector/pgvector:pg17
docker run -d --name ellmgate-dev-redis -p 127.0.0.1:6379:6379 docker.io/library/redis:7-alpine
```

On macOS, `brew services start postgresql@17` and `brew services start redis` work too; on Windows, use containers or WSL. pgvector is not needed for Community Edition.

**2. Create the `.env` files:**

```bash
cp packages/admin-console/.env.example packages/admin-console/.env
cp packages/gateway/.env.example packages/gateway/.env
```

In `packages/admin-console/.env` set (generate each secret with `bun -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`):

```env
DATABASE_URL=postgresql://admin_console:<console database password>@localhost:5432/admin_console
POSTGRES_ADMIN_URL=postgresql://postgres:<postgres password>@localhost:5432/postgres
REDIS_URL=redis://localhost:6379
REQUIRE_REDIS_TLS=false
SECURE_COOKIES=false
ENCRYPTION_KEY=<secret>
ADMIN_CONSOLE_URL=http://localhost:5000
GATEWAY_URL=http://localhost:8787
GATEWAY_TO_CONSOLE_TOKEN=<secret A>
CONSOLE_TO_GATEWAY_TOKEN=<secret B>
```

`DATABASE_URL` must log in as a dedicated role: the console refuses a superuser or `BYPASSRLS` role. `GATEWAY_URL` is required; the console refuses to start without it. The two service tokens must differ, and the gateway needs the same two. `SECURE_COOKIES=false` and a plain `redis://` URL are for local development only; any shared or production deployment keeps `SECURE_COOKIES=true` and uses `rediss://`.

In `packages/gateway/.env` set `GATEWAY_DATABASE_URL=postgres://gateway:<gateway database password>@localhost:5432/ellmgate_gateway`, the same two service tokens and `GATEWAY_ENCRYPTION_KEY`.

Only a debug build of the gateway reads `packages/gateway/.env` (`load_development_dotenv` in `packages/gateway/src/dev_dotenv.rs`); a release build reads its settings only from the environment, which Docker Compose sets in a deployment. `packages/gateway/.env.example` holds production values, and the gateway refuses plain connections unless it is a debug build started with `ELLMGATE_ENV=development` (`development` in `packages/gateway/crates/core/src/transport_policy.rs`). For the local stack above, change these in `packages/gateway/.env`:

```env
ELLMGATE_ENV=development
GATEWAY_ADMIN_CONSOLE_URL=http://localhost:5000
GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL=true
GATEWAY_REDIS_URL=redis://localhost:6379/3
GATEWAY_WEB_SEARCH_URL=http://127.0.0.1:8888
GATEWAY_CONFIG_TRUST_ANCHOR=<pin from the console: Settings > Config signing > Copy pin value>
```

and delete the lines that point at container files that do not exist on your machine: `GATEWAY_REDIS_CA_FILE`, `GATEWAY_TLS_CERT_FILE`, `GATEWAY_TLS_KEY_FILE`, `GATEWAY_TLS_HEALTH_SERVER_NAME`, `GATEWAY_TLS_HEALTH_CA_FILE`, `GATEWAY_METRICS_TLS_CERT_FILE`, `GATEWAY_METRICS_TLS_KEY_FILE`, `GATEWAY_WEB_SEARCH_REQUIRE_TLS` and `GATEWAY_WEB_SEARCH_CA_FILE`. If you do not have the pin yet, `GATEWAY_ALLOW_UNSIGNED_TRUST=true` with `GATEWAY_ALLOW_INSECURE_OIDC=true` replaces it in a debug build. The gateway reads `.env` from its working folder itself (`dotenvy` in `Config::from_env`, `packages/gateway/src/config.rs`), and variables already set in your shell win, so `cargo run` needs no launcher. A release gateway ignores all of this: `development` is false when `debug_assertions` is off, so plain Postgres, Redis, console, listener and search URLs are refused, a release build will not start with `GATEWAY_OIDC_ALLOW_NO_AUDIENCE`, `GATEWAY_OIDC_ALLOW_NO_ISSUER` or `GATEWAY_ALLOW_SUPERUSER_DB` set, and refuses `GATEWAY_ALLOW_UNSIGNED_TRUST` whenever it would be used (`RELEASE_BUILD` in `packages/gateway/src/config.rs`).

**3. Create the roles and databases:**

```bash
bun run setup:local-db
```

`scripts/local-db/setup.ts` reads `DATABASE_URL` and `POSTGRES_ADMIN_URL` from the console's `.env` and `GATEWAY_DATABASE_URL` from the gateway's, creates the `admin_console` and `gateway` roles as `NOSUPERUSER NOBYPASSRLS`, makes each the owner of its database and enables pgvector when the server has it. It is idempotent; `bun run setup:local-db -- --recreate` wipes and recreates both databases.

**4. Start the dev server:**

```bash
bun run --cwd packages/admin-console dev
```

This runs the startup script (`scripts/startup.ts`) first, which:

- Creates the database if it doesn't exist and the role is allowed to
- Runs any pending SQL migrations from `migrations/`
- Verifies Redis connectivity

Then starts the Vite dev server on port 5000, on every interface (`http://localhost:5000`).

**5. Run first-run setup:**

On first boot, while no owner account exists, the console prints a one-time **setup code** to its console log (`First-run setup code: …`). Open `http://localhost:5000/setup`, enter the code and create the owner account. Restarting the console before setup completes replaces the code with a new one. To skip reading the log in scripted environments, set `ADMIN_SETUP_TOKEN` (32 to 256 characters) before the first start.

Then activate the Community licence on **System → License** (the console needs outbound HTTPS to `https://activation.ellmgate.ai`), copy the pin from **System → Settings → Config Signing** into the gateway's `GATEWAY_CONFIG_TRUST_ANCHOR`, and start the gateway with `cargo run` in `packages/gateway` (see [Gateway (Rust) with the search index](#gateway-rust-with-the-search-index)).

### Option B: Docker Compose (full stack)

The repository root `docker-compose.yml` runs the admin console, PostgreSQL and Redis, and the gateway with `--profile gateway`:

```bash
cp .env.example .env
# Fill in the REQUIRED values (DOCKER_TAG, POSTGRES_PASSWORD, ENCRYPTION_KEY, GATEWAY_URL,
# GATEWAY_TO_CONSOLE_TOKEN, CONSOLE_TO_GATEWAY_TOKEN, GATEWAY_ENCRYPTION_KEY) and ADMIN_CONSOLE_URL.
docker compose up -d
docker compose --profile gateway up -d
```

Then read the setup code with `docker logs <console container>` (or `docker compose logs admin-console`) and open `/setup`. The full walk-through, including the Redis TLS certificate the compose file expects, is in [Install with Docker Compose](https://docs.ellmgate.ai/deploy/docker-compose/). To build the three images from this checkout instead of pulling them, see [Server Images](https://docs.ellmgate.ai/build/server-images/).

With that stack running, the PostgreSQL and plain Redis host ports (`POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`) also serve a development console or gateway run on the host, using the `admin_console` and `gateway` roles that `docker/init-databases.sh` creates.

Use **Podman** the same way: `podman compose up -d`.

### Community images

`.github/workflows/community-images.yml` builds the Community admin console, gateway and WebUI images from this repository's own Dockerfiles, once each, into an OCI archive with BuildKit's SBOM and provenance and with `ELLMGATE_VERSION` from `release/version.json` (the image's `org.opencontainers.image.version` label and the console's reported version). It scans that archive with Grype and fails on any High or Critical finding. The push job pushes the same archive unchanged and fails unless the registry digest equals the scanned digest.

- **When it runs:** start it by hand from the Actions tab and choose one image or all three, or let the [public release](#public-release) call it. It runs only in `VINDCOM-HQ/ellmgate`.
- **Where it pushes:** a run builds and scans only. With **push** ticked, and only from `main`, it pushes to the public repositories `vindcomofficial/ellmgate-admin-console-community`, `vindcomofficial/ellmgate-gateway-community` and `vindcomofficial/ellmgate-webui-community`, with an SBOM and provenance.
- **Tags:** each push carries the run's tag (by default `<branch>-<short sha>`, the product version when the public release calls it), and fails if that tag already exists, so a tag never moves. Only the public release moves `latest`, and only for a version without a pre-release suffix; a manual run never does.
- **Digests:** a push records each image's registry digest; when called, the workflow returns them as the outputs `admin-console-digest`, `gateway-digest` and `webui-digest`.
- **Credentials:** the push job reads `DOCKERHUB_COMMUNITY_USERNAME` and `DOCKERHUB_COMMUNITY_TOKEN` from the `community-images` environment. Use a token scoped to those three repositories.

### Public release

`.github/workflows/public-release.yml` publishes a release of the public repository. It runs on every push to `main` and can be started by hand to retry a version that has no release yet.

- **Switch:** nothing publishes until the repository variable `PUBLIC_RELEASE_ENABLED` is `true`. The workflow also runs only in `VINDCOM-HQ/ellmgate` and only on `main`.
- **What triggers a release:** the `product` version in `release/version.json` on the `stable` channel with no `v<version>` tag and no release yet. A `dev` or `beta` channel publishes nothing, so the first public release is `1.0.0` once `version.json` moves to it. A push that keeps an already released version does nothing. The run checks every manifest with `bun run check:versions` first.
- **Release notes:** a stable release needs reviewed notes in `release/notes/<version>.md`: a one-paragraph summary, then Highlights, Added, Changed, Fixed, Security and Known limitations, describing changes to the code in this repository only. Write them before moving `release/version.json` to `stable` and run `bun run check:release-notes <version>`; the release refuses a version without valid notes and inserts them under "What's changed". The format is in the release artefacts documentation.
- **What it builds:** it calls `desktop.yml` (Windows MSI, deb and rpm, with CycloneDX SBOMs; the macOS pkg job is skipped in the public repository) and `vscode-extension.yml` (the VSIX and its SBOM) with `release: false`, so neither drafts a release of its own, then `community-images.yml` with `push: true` and the version as the tag. Images are pushed only after the packages and the VSIX are built.
- **What it publishes:** the tag `v<version>` and a published (not draft) GitHub release with every package, the VSIX, the CycloneDX SBOMs, the SPDX SBOM of each image, one `SHA256SUMS` over all of them, and release notes that link the three Docker Hub repositories with digest-pinned `docker pull` commands. A version with a pre-release suffix is marked as a pre-release.
- **Provenance:** on the public repository the release job attests every attached file and the image push job attests each pushed image (`actions/attest-build-provenance`; only those two jobs get `id-token: write` and `attestations: write`). Verify a file with `gh attestation verify <file> --repo VINDCOM-HQ/ellmgate` and an image with `gh attestation verify oci://docker.io/vindcomofficial/ellmgate-<name>-community@sha256:<digest> --repo VINDCOM-HQ/ellmgate`. The release notes repeat both commands. Attestations are not code signatures and nothing requires them.
- **Version order:** a version that is not greater than the highest existing `v*` tag fails the run. The release job creates the tag through the git refs API, failing if it already exists, and then creates the release with `--verify-tag`.
- **Permissions:** no job in this workflow runs with `contents: write` through the job token. The release job creates the tag and the release with a short-lived token from the **Ellmgate Release** GitHub App (`actions/create-github-app-token`, `RELEASE_APP_CLIENT_ID` variable and `RELEASE_APP_PRIVATE_KEY` secret in the `release-publish` environment, which only the release job uses, scoped to this repository with `contents: write`); images are pushed only from the `community-images` environment. The calls to `desktop.yml` and `vscode-extension.yml` are granted `contents: write` because GitHub refuses to start a run when a called workflow holds any job, even a skipped one, that asks for more; their build jobs request `contents: read` and their own release jobs never run with `release: false`.
- **Owner setup:** the `community-images` environment with the Docker Hub credentials above, a `release` environment limited to `main`, which the package builds run in, and a `release-publish` environment limited to `main`, which only the release job runs in. The **Ellmgate Release** GitHub App (contents write on this repository only, no webhook) with its client ID and private key in the `release-publish` environment (main only, used by the release job alone, so the package build jobs in `release` cannot reach the key), a tag ruleset on `v*` that blocks creation, update, deletion and force pushes for everyone except that App, and immutable releases (Settings, General, Releases), so only the release workflow can create a release tag and a published release, its files and its tag can never change.
- **macOS:** the public repository builds and publishes no macOS package (`desktop.yml` skips `macos-build` and `macos-pkg` there and `supply-chain` accepts the skip only there). macOS packages are built and signed outside this repository and will be published once signing is in place.

### Enterprise SSO

Signing in through an external identity provider is an Enterprise capability. With an Enterprise licence active, configure the provider on the console's **Identity Provider** page (stored in the database). The `SSO_*` environment variables are optional bootstrap values for that page.

For a Microsoft Entra ID test tenant:

1. Go to **Azure Portal** > **Microsoft Entra ID** > **App registrations** > **New registration**.
2. Set the redirect URI to `http://localhost:5000/auth/callback` (for local dev).
3. Under **Certificates & secrets**, create a client secret.
4. Under **API permissions**, add `User.Read` and `GroupMember.Read.All`.
5. Enter the **Application (client) ID**, **Directory (tenant) ID** and secret on the Identity Provider page.

`bun run --cwd packages/admin-console db:seed` seeds a tenant, roles, policies and an admin bound to an IdP user. It needs `SEED_USER_OID`, the Object ID of your Entra user (**Entra ID** > **Users** > your user > **Object ID**), so it is only for Enterprise SSO development. Community development uses `/setup` instead.

```bash
bun run --cwd packages/admin-console db:seed --with-sample-models  # Add sample LLM configs
bun run --cwd packages/admin-console db:seed --force               # Drop and recreate
```

---

## 7. Running other packages

### Desktop UI (SolidJS)

The chat UI lives in `packages/desktop/ui` and runs only inside Desktop; there is no standalone web build or `dev:web` script.

```bash
bun run dev:desktop                                # Tauri dev: Vite on :1420 serving packages/desktop/ui
bun run --cwd packages/desktop/ui e2e:dev          # Test-only browser harness on the Vite dev server, with live reload (needs bun run serve:agent)
bun run --cwd packages/desktop/ui e2e:server       # The same harness built and served with vite preview, as Playwright runs it
```

Development settings for `bun run dev:desktop`, such as `ELLMGATE_ADMIN_CONSOLE_URL` for the debug engine, go in `packages/desktop/.env` (copy `packages/desktop/.env.example`). Bun loads that file when it starts the Tauri CLI from `packages/desktop`, and the debug app and engine inherit it; release builds never read it. The Desktop UI reads no `VITE_*` variable, so `VITE_ELLMGATE_ADMIN_CONSOLE_URL` has no effect there.

`bun run dev:desktop` builds the engine, network proxy and terminal client first, through the same `scripts/dev-sidecars.ts` as the TUI, and only then starts `tauri dev`. The app waits until its engine answers its health check before it signs in: up to 120 s in a debug build (30 s in a release build). If the engine does not start, the sign-in screen shows why, with the engine's last output lines, instead of "The Ellmgate engine is not running" (`packages/desktop/src-tauri/src/engine_start.rs`).

### VS Code extension

```bash
cd sdks/vscode
bun install --frozen-lockfile   # the extension has its own lockfile
bun run dev                     # bundles the debug engine, network proxy and terminal client into bin/, then starts the watch build
```

The extension's build (`esbuild.js`) runs under Node.js 22.

`bun run dev` runs `bun run bundle-engine` (`sdks/vscode/script/bundle-engine.ts`, which calls `scripts/dev-sidecars.ts`) before `bun run watch`, so the Extension Development Host finds a current engine in `bin/`. The repository has no `launch.json`. With `bun run dev` running, start the host from a second shell:

```bash
cp sdks/vscode/.env.example sdks/vscode/.env   # once; ELLMGATE_ENV=development and ELLMGATE_ALLOW_LOCAL_HTTP=true
cd sdks/vscode && bun run dev:host -- <project folder>
```

The extension host, not a `package.json` script, starts the debug engine, and it passes the host's own environment to it, so the development switches have to be in the environment VS Code was started with. On Windows the development extension starts the engine on a loopback TCP port, which needs `ELLMGATE_ENV=development` for plain HTTP; without it the chat shows "Engine TCP requires valid ELLMGATE_ENGINE_TLS_CERT_FILE ...". The extension's own checks for a plain loopback engine, console and `ellmgate.devServerUrl` read the same variable (`ReleasePolicy.allowsLoopbackHttp` in `sdks/vscode/src/enterprise/release-policy.ts`). `dev:host` (`sdks/vscode/script/dev-host.ts`) runs `code --new-window --extensionDevelopmentPath=<repo>/sdks/vscode` through `scripts/dev-launch.ts`, so `sdks/vscode/.env` reaches the host and the engine, and your shell still wins. `F5` in a window opened on `sdks/vscode` (`code sdks/vscode`) works too, but only if that VS Code was started from a shell that already has those variables. From a window on the repository root, `F5` loads the root folder, which is not an extension. `.vscodeignore` leaves `.env` and `.env.*` out of the VSIX.

A release VSIX ignores the switches: `ELLMGATE_RELEASE_BUILD` is compiled to `true` (`esbuild.js --production`), which turns off the plain loopback checks and the developer settings, and `ReleasePolicy.sidecarEnv` passes the engine only an allowlist of system variables, with no `ELLMGATE_ENV`.

The extension does not wait for the engine while it activates, so the chat view shows **Starting Ellmgate** at once and names the step it is on (`sdks/vscode/src/panel/boot.ts`). The development extension waits up to 120 s for a cold debug engine. If the engine stops or never becomes ready, or the engine refuses the sign-in settings, the chat shows a card with the cause, the engine's own last output lines and the next steps, worded like the TUI's start-up guidance in the table above (`sdks/vscode/src/panel/startup-guidance.ts`), with **Try again**, **Enrolment Status** and **Show Log** as they apply. The same text goes to the **Ellmgate** output channel. A development build sets `ELLMGATE_LOG_DIR` to the extension's VS Code log folder unless it is already set, so the debug engine's `ellmgate-engine.log` sits beside `Ellmgate.log` (**Developer: Open Extension Logs Folder**, then `vindcom.ellmgate`). With no folder open, the engine works in an empty folder in the extension's storage. Before this, a debug engine started with no folder open wrote `.logs` into VS Code's install folder.

### Gateway (Rust) with the search index

AI web search goes through the gateway, which queries a SearXNG search index. For gateway
development, run the bundled index on its own and point a host-run gateway at it:

```bash
docker compose up -d searxng

# packages/gateway/.env (or the shell)
GATEWAY_WEB_SEARCH_URL=http://127.0.0.1:8888

cd packages/gateway && cargo run
```

The other local values the gateway needs, including `ELLMGATE_ENV=development`, are in [Option A](#option-a-development-server-recommended-for-development), step 2.

`docker compose up -d searxng` starts only SearXNG (it has no dependencies) and binds it to
`127.0.0.1:8888`. Compose still interpolates the whole file, so the repo-root `.env` needs the
required variables listed in `.env.example`. Check it with
`curl 'http://127.0.0.1:8888/search?format=json&q=test'`. Engine settings live in
`docker/searxng/settings.yml`; restart the container after editing them
(`docker compose restart searxng`). Stop it with `docker compose stop searxng`.

### Desktop app (Tauri v2)

Requires the Rust toolchain and the Tauri system libraries for your platform (WebView2 on Windows, WebKitGTK 4.1 on Linux). See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
bun run dev:desktop
```

Use `bun run dev:desktop` rather than `tauri dev` on its own: it stages the debug engine, network proxy and terminal client as sidecars first (`packages/desktop/scripts/stage-dev-sidecars.ts`).

### Documentation site (Astro)

```bash
bun run dev:webdocs
```

Equivalent from the package directory:

```bash
bun run --cwd packages/webdocs dev
```

The Teams, Slack and Discord bot hosts are Enterprise components and are not part of the Community repository.

---

## 8. Database management (Drizzle ORM)

The admin console uses Drizzle ORM with PostgreSQL. Schema files live in `packages/admin-console/src/schema/*.sql.ts`.

```bash
cd packages/admin-console

# Apply pending migrations:
bun run db:migrate

# Check src/schema against a freshly migrated scratch database
# (needs a local DATABASE_URL whose database name contains "test"):
bun run db:drift

# Open Drizzle Studio (visual DB browser):
bun run db:studio
```

Migration SQL files are written by hand, stored in `packages/admin-console/migrations/` and applied automatically on startup via the startup script. drizzle-kit does not generate them. Add the next numbered SQL file, mirror the change in `src/schema/*.sql.ts`, then run `bun run db:drift`.

---

## 9. Type checking

```bash
# All packages (via Turborepo)
bun turbo typecheck

# Individual package
npx tsc --noEmit --project packages/admin-console/tsconfig.json

# Rust crates (TUI and engine)
cargo clippy --manifest-path packages/ellmgate-tui/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path packages/ellmgate-engine/Cargo.toml --all-targets -- -D warnings
```

---

## 10. Testing

```bash
# All package tests (via Turborepo)
bun turbo test

# Individual packages
bun test --cwd packages/enterprise-core
cargo test --manifest-path packages/ellmgate-engine/Cargo.toml

# Desktop UI tests
bun run --cwd packages/desktop/ui test:unit      # Unit tests (happy-dom)
bun run --cwd packages/desktop/ui test:e2e       # E2E tests (Playwright)
```

Control conformance (controls proven end to end through the console and gateway, against a fake provider and live models, in every edition) has its own stack and runs in the pre-commit hook and develop CI:

```bash
bun run controls up              # start the local stack once (Docker)
bun run controls run             # fake-provider lane, every edition cell
bun run controls run --lane live # needs CONFORMANCE_OPENAI_API_KEY and CONFORMANCE_ANTHROPIC_API_KEY
```

> **Important:** `bun test` (and `bun run test`) at the repository root is refused. The root `bunfig.toml` sets the test root to `scripts/root-test-guard/`, whose only test fails with instructions, so nothing else is scanned. Run tests inside a package, use `bun turbo test` for all packages, or name a root-level suite by path (`bun test ./scripts/community`).

`bun turbo test` runs every workspace package's `test` script (the CI `unit` job in `.github/workflows/test.yml` runs exactly this). Turborepo runs tasks in strict environment mode: only `CI` and the system variables listed under the `test` task's `passThroughEnv` in `turbo.json` reach the tests, so `DATABASE_URL` and the other `*_DATABASE_URL` variables are dropped and the real-database suites skip. Run those directly in the package (as the `admin-console-db-tests` workflow does). With `CI=true` the Compose render tests require `docker compose` or `podman compose` instead of skipping. The admin console's `pretest` runs `svelte-kit sync` so `$lib` resolves. A few boundary tests read `git status` and fail while the working tree has uncommitted changes under the paths they guard; they pass on a clean checkout.

### Deleting directories in tests and scripts

Bun 1.4.3 on Windows treats `rm("", { recursive: true })` as the working directory and empties it. Rust's `std::fs::remove_dir_all(".")` also empties the working directory.

TypeScript and JavaScript code creates and deletes temporary directories only through `@vindcom/platform-core/testing/scratch-dir`:

- `createScratchDir(prefix)` / `createScratchDirSync(prefix)` create a directory directly under the OS temp directory with a marker file holding a random token.
- `removeScratchDir(dir)` / `removeScratchDirSync(dir)` do nothing for `undefined` or a directory that is already gone. They refuse an empty, relative or non-temp path, a `\\?\` or `\\.\` (or `//?/`, `//./`) device-namespace path, the temp directory itself, a nested path, a symlink or junction, a missing or mismatched marker, and any directory that contains the working directory. Path comparison is case-insensitive on Windows and resolves 8.3 short names; a junction nested inside a scratch directory is removed as a link, not followed.
- `removeScratchDescendant(root, target)` / `removeScratchDescendantSync(root, target)` delete a directory strictly inside a marked scratch directory, for example an engine-created worktree inside an e2e sandbox. `packages/desktop/ui/script/e2e-local.ts` passes its sandbox to Playwright as `ELLMGATE_E2E_SANDBOX_DIR` and `ELLMGATE_E2E_SANDBOX_TOKEN`.

`packages/platform-core/src/testing/recursive-remove-repo.guard.test.ts` scans every `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` and `.svelte` file (`<script>` blocks only) from `git ls-files --cached --others --exclude-standard`, outside `.claude/`. It parses each file with the TypeScript compiler API (`packages/platform-core/src/testing/recursive-remove-ast.ts`) and flags:

- a call to `rm`, `rmSync`, `rmdir` or `rmdirSync`, including names imported from `fs`, `node:fs`, `fs/promises` or `node:fs/promises` under an alias (`import { rmSync as nuke }`, `const { rmSync: zap } = require("node:fs")`) and any property access such as `fs.rm` or `fs.promises.rm`, when the second argument is an object literal with `recursive` or a spread, or is not an object literal at all (a variable, a call), or when any argument is spread. `rm("", { recursive: true })` is therefore flagged.
- a string, template or `+` concatenation passed to `exec`, `execSync`, `execFile`, `execFileSync`, `execa*` or `spawn`/`spawnSync` (including `Bun.spawn*`), or a `$`/`Bun.$` tagged template, whose literal text contains `rm -r…`/`rm --recursive`, `Remove-Item … -Recurse` or `rd /s`/`rmdir /s`.

It does not follow values across files or through variables holding command strings, so a command assembled elsewhere and passed in as a variable is not seen. Comments and plain string data are ignored. Every allowlist entry names the file, a reason of at least 40 characters and the exact number of hits; any other hit, or a changed count, fails the test. Code that cannot depend on platform-core imports the helper by relative path: `packages/gateway/scripts` (a Rust package without a `package.json` workspace entry) and `scripts/context-language-e2e`.

Rust code uses the `ellmgate-safe-remove` crate (`packages/safe-remove-rs`, no dependencies; its tests run in `.github/workflows/local-storage-security.yml` on Linux, macOS and Windows):

- `ScratchDir::new(prefix)` creates a directory directly under the canonical OS temp directory, with the same `.ellmgate-test-scratch` marker holding a 64-character random token. `ScratchDir::new_in(base, prefix)` does the same under another absolute, non-root base; the Linux and macOS sandbox tests use it for workspaces that must live under `HOME`. Dropping the value or calling `remove()` deletes the directory. `remove_scratch_dir(path, token)` and `remove_scratch_dir_in(base, path, token)` do nothing for a directory that is already gone, and refuse an empty, relative or `..` path, the scratch root itself, anything that is not a direct child of the root, a symlink or junction (any Windows reparse point), a token shorter than 32 characters, a missing or mismatched marker, and a directory that is or contains the working directory, `CARGO_MANIFEST_DIR` or the home directory.
- `check_removal_target(path)` and `remove_dir_all_checked(path)` are for runtime code deleting a directory it owns. They refuse an empty, relative or `..` path, a filesystem root, the OS temp directory itself, a symlink or junction, a non-directory, and a directory that is or contains the working directory, `CARGO_MANIFEST_DIR` or any home directory. A missing target falls through to `remove_dir_all`, which reports `NotFound`. A refusal is an `io::Error` of kind `InvalidInput`; `refusal_of(&error)` returns the reason.
- Every non-empty `HOME` and `USERPROFILE` is protected, not just the first. A home that does not exist is resolved through its nearest existing ancestor, so its ancestors (for example `C:\Users`) stay protected.
- Any Windows reparse point is refused, not only symlinks and junctions. That includes OneDrive and other cloud-file placeholders, so a directory inside a synced folder cannot be removed through the helper.
- `check_removal_target` is a protected-path guard, not a containment check. It refuses paths that would take out the working directory, the crate, a home directory, the temp root or a filesystem root, but it does not prove the caller owns the path. Callers must build the target from a directory they own, as `write_skill_files` does with `<managed dir>/skills/<name>`. For test directories use `ScratchDir`, whose marker check does prove ownership.
- Runtime deletions that go through the guard: `SecureStore::discard` (`packages/local-storage-rs/src/lib.rs`), managed-skill pruning in `packages/ellmgate-engine/crates/ellmgate-engine/src/provision/write.rs` (which also refuses a non-absolute managed directory before writing anything) and the TUI's unix socket-directory cleanup (`packages/ellmgate-tui/crates/ellmgate-tui/src/sidecar.rs`, which also falls back to `/tmp` for an empty or relative `XDG_RUNTIME_DIR`).

Most existing Rust tests still call `std::fs::remove_dir_all` on uniquely named children of `std::env::temp_dir()`; new tests use `ScratchDir`. There is no Rust equivalent of the repository scan above.

---

## 11. Building

```bash
# Build all packages (respects dependency order)
bun turbo build

# Build specific packages
bun run --cwd packages/ellmgate-tui build     # TUI binary
bun run --cwd packages/admin-console build    # SvelteKit production build
bun run --cwd packages/enterprise-core build  # Shared schemas
bun run --cwd packages/sdk/js build           # SDK
```

### Versions

Every shipped artefact takes one product version from `release/version.json` (`0.x` until public release). Do not edit `version` in a `package.json` or `Cargo.toml` by hand: released manifests are listed in `release/manifests.json`, everything else stays `0.0.0`. Run `bun run check:versions` after touching a manifest. A local Rust build reports `<version>+local`; set `ELLMGATE_VERSION` to stamp an exact version. Details: [The Product Version](https://docs.ellmgate.ai/build/#the-product-version).

If you still have a Desktop app or VS Code extension at version `1.1.53` from an earlier dev build, uninstall it once before installing a current build; Windows and VS Code otherwise treat `1.0.0` as a downgrade.

---

## 12. Code style

- **Prettier**: configured in root `package.json` (no semicolons, 120 char width)
- **Commit guard**: git hooks and CI checks for comments, `console.log`, secrets and personal data (`packages/repo-guard`, `bun run guard:doctor`)
- **Third-party notices**: generated per artefact from the lockfiles with `bun run notices` and checked in CI with `bun run check:notices`
- **No semicolons** across the codebase
- **Immutable patterns**: avoid mutation, spread to create new objects

```bash
# Format all files
npx prettier --write .
```

---

## 13. Git workflow

| Branch      | Purpose                                                          |
| ----------- | ---------------------------------------------------------------- |
| `main`      | Releases; the target of every pull request                       |
| `feature/*` | Feature branches in your fork, created from an up-to-date `main` |
| `fix/*`     | Bug fix branches in your fork, created from an up-to-date `main` |

Rebase your branch on `main` instead of merging `main` into it. [CONTRIBUTING.md](./CONTRIBUTING.md) explains how to keep your fork in sync and how accepted pull requests reach a release.

Commit message format:

```
feat: add per-tool RBAC for MCP servers
fix: forward credentialKey during config-update reload
refactor: extract encryption helpers
docs: update deployment guide
test: add unit tests for policy engine
chore: bump dependencies
```

---

## Troubleshooting

### `bun install` fails with trusted dependencies error

The root `package.json` has `trustedDependencies` for native modules (esbuild, protobufjs, tree-sitter). If you see permission errors, try:

```bash
rm -rf node_modules && bun install
```

### Admin console won't start: database connection refused

Ensure PostgreSQL is running and your `DATABASE_URL` is correct:

```bash
psql -U postgres -c "SELECT 1"
```

### Admin console won't start: Redis not reachable

The startup script will warn but continue if Redis is down. Redis is required for config push/pull and tenant caching. Ensure it's running:

```bash
redis-cli ping
```

### Type errors after pulling new changes

Shared schemas in `enterprise-core` may have changed. Rebuild dependencies first:

```bash
bun turbo build --filter=@vindcom/enterprise-core
bun turbo typecheck
```

### Drizzle schema out of sync with the migrations

If `bun run db:drift` reports drift, the SQL migrations are the source of truth. Fix the
`src/schema/*.sql.ts` declaration, or add a migration if the database really needs to change (see
[Database management](#8-database-management-drizzle-orm)).
There is no `db:push` script: `drizzle-kit push` drops the RLS policies and CHECK constraints the
Drizzle schema does not declare, so never run it against a database the migrations built.

### Port conflicts

Default ports: admin console dev on `5000`, gateway on `8787`, WebUI dev on `4455`, Desktop UI dev on `1420`, engine (`serve:agent`) on `4096`, Docker admin console on `3000`. The console dev server always uses `5000`; on macOS, turn off AirPlay Receiver (System Settings → General → AirDrop & Handoff), which also listens there. If a port is in use:

```bash
# Check what's using it
lsof -i :3000  # macOS/Linux
netstat -ano | findstr :3000  # Windows
```

---

## Technology stack

| Layer         | Technology                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------- |
| Runtime       | Bun 1.4.3                                                                                       |
| Language      | TypeScript 5.8 (6.0 in the admin console) · Rust (engine, TUI, desktop, gateway, sandbox)       |
| Monorepo      | Turborepo 2.11                                                                                  |
| TUI rendering | Rust + Ratatui (`packages/ellmgate-tui`), Rust engine sidecar (`packages/ellmgate-engine`)      |
| Admin console | SvelteKit 3 + Svelte 5 + Drizzle 0.45                                                           |
| Web/agent UI  | SolidJS + Vite + Kobalte                                                                        |
| Desktop       | Tauri v2.9 + SolidJS + Rust                                                                     |
| Gateway       | Rust + Axum + tokio                                                                             |
| Docs site     | Astro + Starlight (`packages/webdocs`)                                                          |
| Database      | PostgreSQL 15+ (pgvector for Enterprise features only) · Drizzle ORM 0.44                       |
| Cache         | Redis 7+ · ioredis 5.6                                                                          |
| Auth          | OIDC: console as local issuer (Community); Entra ID, Google, Okta, Auth0, Keycloak (Enterprise) |
| Styling       | Tailwind CSS 4.x                                                                                |
| Testing       | Bun test · Playwright · `cargo test`                                                            |
| AI providers  | 15+ providers through the gateway (Anthropic, OpenAI, Google, Bedrock, Azure, Groq, …)          |

---

## Useful links

- [Run from Source](https://docs.ellmgate.ai/build/run-from-source/): run every part locally from a clone, step by step
- [Build from Source](https://docs.ellmgate.ai/build/): release images, packages and installers
- [How Ellmgate works](https://docs.ellmgate.ai/platform/platform-overview/): how the console, gateway and clients fit together
- [Admin console guide](https://docs.ellmgate.ai/admin-console/getting-started/): every console page
- [Engine API and SDK](https://docs.ellmgate.ai/reference/engine-api-and-sdk/): the engine's HTTP API and the TypeScript SDK
- [Documentation source](packages/webdocs/): the source of docs.ellmgate.ai
- [Security model](./SECURITY.md): threat model and security controls
