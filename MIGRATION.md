# Migration

The first public release of Ellmgate is a clean break. There is no upgrade path from development or pilot builds made before it.

- Sessions, device stores, TUI preferences and local files written by those builds are not read, converted or imported.
- The engine API, the gateway API, the provisioning format and the store format have no compatibility aliases, fallback routes or legacy fields for older clients. Every artefact of a release talks only to artefacts of the same release.
- Admin console, gateway and Enterprise feature databases created by those builds are not supported. Start from empty databases.

## Moving from a development build

1. Uninstall every development build of Desktop, the engine and TUI packages, the enrolment policy packages and the VS Code extension. A build from before the product version was reset (for example `1.1.53`) must be removed first, because Windows Installer and VS Code treat the `0.x` and `1.0.0` versions as a downgrade.
2. Delete the engine data folder of each user: `%LOCALAPPDATA%\Ellmgate` on Windows, `~/Library/Application Support/ellmgate` on macOS and `$XDG_DATA_HOME/ellmgate` (or `~/.local/share/ellmgate`) on Linux. See [the Ellmgate documentation](https://docs.ellmgate.ai).
3. Drop and recreate the admin console, gateway and any Enterprise feature databases, then start the release images; the migrations run on start. See [the Ellmgate documentation](https://docs.ellmgate.ai).
4. Install the release packages ([the Ellmgate documentation](https://docs.ellmgate.ai)) and enrol every device again.

## After the first public release

Changes between public releases are listed in [CHANGELOG.md](CHANGELOG.md). Admin console schema changes ship as numbered SQL migrations with a rollback script each, and the OS packages upgrade in place. When a release needs operator action before or after the upgrade, its changelog entry says so and the steps are added here.

Questions: support@vindcom.com.au.
