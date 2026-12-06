# Ellmgate terminal client

The Rust terminal client (`ellmgate-tui`). It starts the Ellmgate engine (`packages/ellmgate-engine`) as a sidecar and talks to it over the engine API.

## Development

From the repository root:

```bash
bun dev
```

or from this folder:

```bash
bun run dev                                   # Enterprise binary when the Enterprise packages are present, otherwise Community
bun run dev:community                         # always the Community binary
bun run dev -- enroll <console-url> --token-stdin
bun run dev -- enrollment status
```

Each of these first runs `scripts/predev.ts`. It builds the debug engine of the checked-out edition and the debug network proxy through the shared `scripts/dev-sidecars.ts` at the repository root, and copies them into `target/debug` beside the TUI. Only then does cargo build and start the TUI. The first build on a fresh clone takes several minutes and says so before it starts; after that a run with no source changes only checks that nothing changed. The Desktop and VS Code dev flows use the same shared builder and target folders, so they do not rebuild each other's work.

`crates/ellmgate-tui/build.rs` only embeds the Windows version resource. It does not build or copy the engine, so `cargo run -p ellmgate-tui` on its own uses whatever `bun run bundle-engine` placed last. A debug TUI without an engine beside it says how to build one.

Development settings go in `.env` (copy `.env.example`). Only debug builds load it, and the engine the TUI starts inherits it. The most common one is `ELLMGATE_ADMIN_CONSOLE_URL`, the admin console a debug engine uses before the device is enrolled.

### Start-up

`Starting the Ellmgate server...` is followed by a health check of the engine. The TUI waits up to 120 s in a debug build (20 s in a release build) and prints progress every 10 s. If the engine stops, prints nothing, never opens its local connection or never answers its health check, the TUI exits with that cause and the engine's own last output lines, plus the folder of the full log (`src/sidecar_wait.rs`).

When the engine is up but cannot get the admin console's sign-in settings, the TUI turns the engine's refusal code and enrolment state into a specific message (`src/startup_guidance.rs`). It shows the message in the window and prints it on the terminal when you quit:

- No admin console is configured: in a debug build, how to start one (`cd packages/admin-console && bun run dev`), set `ELLMGATE_ADMIN_CONSOLE_URL` in `.env` and enrol.
- Not enrolled with the configured console: the enrol command.
- Enrolled with a different admin console: `enrollment status`, `unenroll --yes` (or `unenroll --machine --yes` from an administrator shell for a device-wide enrolment), then enrol again.
- The admin console cannot be reached: check that it is running and that `.env` points at it.

Release builds give the same causes with `ellmgate-tui` commands and never mention `.env`.

## Release build

```bash
bun run build
```

`prebuild` places the release engine and network proxy in `target/release` through `scripts/predev.ts --release`; then `scripts/tui-edition.sh build --release` builds the TUI. Release packages are built by `.github/workflows/desktop.yml` and `packaging/linux/build-cli.sh`, not by these scripts.

## Tests

```bash
bun test ./scripts                       # dev script order and profile choice
cargo test -p ellmgate-tui               # Rust unit tests
cargo clippy -p ellmgate-tui --all-targets -- -D warnings
```
