import { DOC_MENTION_ALLOWLIST } from "./scan-allowlist-docs"
import type { AllowEntry } from "./scan-allowlist-types"

export type { AllowEntry }

const CODE_ALLOWLIST: readonly AllowEntry[] = [
  { file: "editions.json", reason: "the edition registry names every Enterprise path and package" },
  { file: "scripts/community/", reason: "export tooling and its fixtures name the edition registry by design" },
  { file: "scripts/community-build-check.ts", reason: "export tooling" },
  { file: "scripts/community-export.ts", reason: "export tooling" },
  {
    file: "licence.md",
    contains: "top-level `ee/` directory",
    reason: "the licence defines Enterprise Components by the ee/ directory",
  },
  {
    file: "packages/admin-console/static/legal/licence.md",
    contains: "top-level `ee/` directory",
    reason: "the bundled licence copy defines Enterprise Components by the ee/ directory",
  },
  {
    file: "sdks/vscode/licence.md",
    contains: "top-level `ee/` directory",
    reason:
      "the VS Code extension ships the same licence copy, which defines Enterprise Components by the ee/ directory",
  },
  {
    file: "packages/desktop/src-tauri/installer/licence.txt",
    contains: "top-level ee/ directory",
    reason:
      "the installer licence page is licence.md as plain text, which defines Enterprise Components by the ee/ directory",
  },
  {
    file: "packages/platform-core/src/testing/secret-scan-corpus-allowlist.ts",
    reason: "lists Enterprise paths that the secret scan skips",
  },
  {
    file: "packages/platform-core/test/legacy-cli-removed.test.ts",
    reason: "lists Enterprise paths that the legacy CLI scan skips",
  },
  {
    file: "packages/admin-console/src/routes/commands/+page.svelte",
    contains: ".ellmgate/command/*.md",
    reason: "names the product's project command folder convention, not the excluded repository folder",
  },
  {
    file: "packages/platform-core/src/testing/recursive-remove-repo.guard.test.ts",
    contains: 'IGNORED_PREFIXES = [".claude/"]',
    reason: "skips a local tool folder during the scan; it is not a reference to repository content",
  },
  {
    file: "packages/admin-console/src/admin-console-enterprise-modules.d.ts",
    reason: "ambient declarations for Enterprise specifiers that may be absent",
  },
  {
    file: "packages/admin-console/src/enterprise-bot-console.d.ts",
    reason: "ambient declarations for an Enterprise specifier that may be absent",
  },
  {
    file: "packages/admin-console/scripts/vite-threat-feed-worker.ts",
    contains: "ee/admin-console-enterprise/src/web-threat-feeds/pack-worker.ts",
    reason: "the worker bundle is built only when the Enterprise source exists",
  },
  {
    file: "sdks/vscode/src/enterprise/enterprise-loader.ts",
    reason: "the fail-closed VS Code loader imports the Enterprise specifier dynamically",
  },
  {
    file: "sdks/vscode/src/enterprise-modules.d.ts",
    reason: "ambient declarations for an Enterprise specifier that may be absent",
  },
  {
    file: "packages/platform-core/src/testing/recursive-remove-repo.guard.test.ts",
    contains: "ee/admin-console-enterprise/src/web-threat-feeds/pack-runner.ts",
    reason: "an allowlist entry for an Enterprise file; the guard expects it only where the file exists",
  },
  {
    file: "packages/admin-console/scripts/run-hivemind-migrations.ts",
    contains: "ee/hivemind",
    reason: "migration lookup returns null when the directory is absent",
  },
  {
    file: "packages/admin-console/scripts/run-hivemind-migrations.test.ts",
    contains: "ee/hivemind",
    reason: "covers the absent-directory lookup",
  },
  {
    file: "packages/admin-console/scripts/enterprise-console-migrations.ts",
    contains: "ee/admin-console-enterprise",
    reason: "Enterprise console migration chain lookup returns null when the directory is absent",
  },
  {
    file: "packages/admin-console/scripts/enterprise-console-migrations.test.ts",
    contains: "ee/admin-console-enterprise",
    reason: "covers the absent-directory lookup for the Enterprise console migration chain",
  },
  {
    file: "packages/admin-console/src/lib/server/enterprise/loaders/",
    reason: "the fail-closed loader seam imports Enterprise specifiers dynamically",
  },
  {
    file: "packages/admin-console/src/enterprise-modules.d.ts",
    reason: "ambient declarations for Enterprise specifiers that may be absent",
  },
  {
    file: "packages/admin-console/src/lib/enterprise-ui/loaders/",
    reason: "the fail-closed console UI view loaders import Enterprise view registries dynamically",
  },
  {
    file: "packages/admin-console/src/admin-console-ui-enterprise-modules.d.ts",
    reason: "ambient declarations for Enterprise console UI view registries that may be absent",
  },
  {
    file: "packages/admin-console/src/routes/api/v1/bot-hosts/server.test.ts",
    contains: "@vindcom/bot-console",
    reason: "mocks the Enterprise specifier as absent to prove the bot host routes fail closed",
  },
  {
    file: "packages/admin-console/src/routes/api/v1/device/bot-host/enterprise-shell.security.test.ts",
    contains: "@vindcom/bot-console",
    reason: "mocks the Enterprise specifier as absent to prove the device bot host routes fail closed",
  },
  {
    file: "packages/admin-console/src/lib/server/bot-host-account-route.test-support.ts",
    contains: "@vindcom/bot-console",
    reason:
      "test support that mocks the Enterprise specifier so the account link routes are tested without the Enterprise package",
  },
  {
    file: "packages/admin-console/src/lib/server/evaluations-route.test.ts",
    contains: "@vindcom/admin-console-enterprise/evaluations",
    reason: "mocks the Enterprise specifier as absent to prove the evaluations routes fail closed",
  },
  {
    file: "packages/webui/src/utils/enterprise-loader.ts",
    reason: "the fail-closed WebUI loader imports the Enterprise specifier dynamically",
  },
  {
    file: "packages/webui/src/enterprise-modules.d.ts",
    reason: "ambient declarations for Enterprise specifiers that may be absent",
  },
  {
    file: "scripts/compose-release.sh",
    contains: "ee/deploy/compose.hivemind",
    reason: "the overlay is added only when the file exists",
  },
  {
    file: "scripts/compose-release.sh",
    contains: "ee/deploy/compose.enterprise",
    reason: "the Enterprise overlay is added only when the file exists",
  },
  {
    file: "playwright.config.ts",
    contains: '"ee/hivemind/**"',
    reason: "an ignore glob that matches nothing in a Community tree",
  },
  {
    file: "packages/ellmgate-tui/scripts/tui-edition.sh",
    contains: "ee/ellmgate-tui-enterprise/Cargo.toml",
    reason: "the Enterprise binary is chosen only when its manifest exists",
  },
  {
    file: "packages/ellmgate-tui/scripts/tui-edition.sh",
    contains: 'ellmgate-tui-enterprise"',
    reason: "the Enterprise binary name is used only after the Enterprise manifest check",
  },
  {
    file: "packages/ellmgate-engine/scripts/engine-edition.sh",
    contains: "ee/engine-enterprise/Cargo.toml",
    reason: "the Enterprise engine is chosen only when its manifest exists",
  },
  {
    file: "packages/ellmgate-tui/crates/ellmgate-tui/build.rs",
    contains: 'const ENTERPRISE_ENGINE_CRATE: &str = "engine-enterprise";',
    reason: "the bundled engine is the Enterprise crate only when its manifest exists",
  },
  {
    file: "packages/ellmgate-tui/scripts/cargo-runner.sh",
    contains: "ellmgate-tui | ellmgate-tui-enterprise)",
    reason: "signs whichever TUI binary was built; the Enterprise name never matches in a Community tree",
  },
  {
    file: "packages/gateway/crates/core/src/migration_bands.rs",
    contains: 'directory: "ee/gateway-enterprise/migrations"',
    reason: "a label naming where the Enterprise migration band lives; the Community gateway never reads it",
  },
  {
    file: "packages/gateway/scripts/repair-migration-checksums.sh",
    contains: 'ENT_MIG_DIR="$HERE/../../ee/gateway-enterprise/migrations"',
    reason: "the script exits without changes when the Enterprise migration set is absent",
  },
  {
    file: "packages/gateway/src/device_assertion/source_scan_tests.rs",
    contains: '!source.contains("gateway_enterprise")',
    reason: "the test asserts the device check never names the Enterprise crate",
  },
  {
    file: "packages/platform-core/src/testing/secret-scan-corpus-allowlist.ts",
    contains: "enterpriseOnly: true",
    reason: "an Enterprise-only entry that the stale check skips when the file is absent",
  },
]

export const COMMUNITY_SCAN_ALLOWLIST: readonly AllowEntry[] = [...CODE_ALLOWLIST, ...DOC_MENTION_ALLOWLIST]
