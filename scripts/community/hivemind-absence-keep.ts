import { CONSOLE_ROLES_KEEP } from "./hivemind-absence-keep-console-roles"
import { PUBLIC_DOCS_KEEP } from "./hivemind-absence-keep-public-docs"

export type KeepCategory = "plumbing" | "security-control" | "absence-guard" | "migration" | "tool-seam" | "doc"
export type KeepEntry = readonly [file: string, category: KeepCategory, reason: string]

const BASE_KEEP: readonly KeepEntry[] = [
  [
    "packages/admin-console/README.md",
    "doc",
    "documents the HiveMind entitlement broker route and the Enterprise loader table",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/activate-community.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/activate.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/egt-vector.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/entitlement-token.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/heartbeat.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/status.json",
    "plumbing",
    "activation server wire-contract fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/e2e/helpers/auth.ts",
    "absence-guard",
    "fixture shape for the Community-deny e2e licence mint",
  ],
  [
    "packages/admin-console/scripts/vite-e2e-wiki-fixture.ts",
    "absence-guard",
    "dev-server-only harness endpoint that mints the Community-deny e2e fixture sessions",
  ],
  [
    "packages/admin-console/test/e2e-wiki-fixture-harness.test.ts",
    "absence-guard",
    "covers the e2e fixture harness endpoint",
  ],
  ["packages/admin-console/e2e/wiki-community-deny.e2e.ts", "absence-guard", "asserts Community is refused the wiki"],
  [
    "packages/admin-console/migrations/0133_drop_v05_hivemind_ci.sql",
    "migration",
    "drops the retired v0.5 schema; applied migrations are immutable",
  ],
  [
    "packages/admin-console/migrations/rollback/0133_drop_v05_hivemind_ci.down.sql",
    "migration",
    "rollback refusal for migration 0133",
  ],
  ["packages/admin-console/package.json", "plumbing", "db:hivemind-migrate script for the migration runner (D3)"],
  [
    "packages/admin-console/scripts/e2e-scratch-db.ts",
    "security-control",
    "strips HIVEMIND_DATABASE_URL so e2e never touches a real database",
  ],
  ["packages/admin-console/scripts/migrate-hivemind.ts", "plumbing", "HiveMind migration runner entry (D3)"],
  [
    "packages/admin-console/scripts/run-hivemind-migrations.test.ts",
    "plumbing",
    "covers the absent-directory lookup of the runner (D3)",
  ],
  [
    "packages/admin-console/scripts/run-hivemind-migrations.ts",
    "plumbing",
    "HiveMind migration runner; null when the Enterprise migrations are absent (D3)",
  ],
  [
    "packages/admin-console/scripts/run-migrations.test.ts",
    "migration",
    "asserts no shipped migration recreates the schema 0133 retired",
  ],
  [
    "packages/admin-console/scripts/run-migrations.ts",
    "migration",
    "pgvector deferral matches the retired names that 0133 drops",
  ],
  [
    "packages/admin-console/scripts/startup.ts",
    "plumbing",
    "runs the HiveMind migration runner when its URL and directory exist (D3)",
  ],
  [
    "packages/admin-console/scripts/test-observability-scratch.ts",
    "security-control",
    "blanks HIVEMIND_DATABASE_URL for scratch test isolation",
  ],
  [
    "packages/admin-console/server.js",
    "plumbing",
    "production boot runs the HiveMind migration runner when present (D3)",
  ],
  [
    "packages/admin-console/src/admin-console-ui-enterprise-modules.d.ts",
    "plumbing",
    "ambient types for the Enterprise wiki view registry",
  ],
  [
    "packages/admin-console/src/enterprise-modules.d.ts",
    "plumbing",
    "ambient types for the Enterprise HiveMind console specifiers",
  ],
  [
    "packages/admin-console/src/hooks.server.handle.test.ts",
    "security-control",
    "covers the internal HiveMind entitlement route guard",
  ],
  [
    "packages/admin-console/src/lib/enterprise-intelligence-sidebar.test.ts",
    "absence-guard",
    "asserts every wiki nav child is covered by the licence deny",
  ],
  ["packages/admin-console/src/lib/enterprise-ui/loaders/wiki.ts", "plumbing", "fail-closed wiki view loader types"],
  [
    "packages/admin-console/src/lib/enterprise-ui/route-shell.guard.test.ts",
    "absence-guard",
    "asserts every Enterprise route shell is gated",
  ],
  [
    "packages/admin-console/src/lib/permission-rules.test.ts",
    "absence-guard",
    "asserts Community has no HiveMind tool category and keeps unknown keys",
  ],
  [
    "packages/admin-console/src/lib/server/audit-route-coverage.test.ts",
    "absence-guard",
    "audit coverage maps the wiki seam to its loader",
  ],
  [
    "packages/admin-console/src/lib/server/auto-provision.test.ts",
    "absence-guard",
    "asserts Community seeds no HiveMind permission",
  ],
  [
    "packages/admin-console/src/lib/server/client-address.test.ts",
    "security-control",
    "covers the direct-caller prefix of the internal entitlement route",
  ],
  [
    "packages/admin-console/src/lib/server/client-address.ts",
    "security-control",
    "internal entitlement route is a direct service caller",
  ],
  [
    "packages/admin-console/src/lib/server/config-etag.test.ts",
    "absence-guard",
    "asserts no HiveMind etag part without an Enterprise section",
  ],
  [
    "packages/admin-console/src/lib/server/e2e-wiki-fixture.test.ts",
    "absence-guard",
    "fixture proves Community licences lack the HiveMind flag",
  ],
  [
    "packages/admin-console/src/lib/server/e2e-wiki-fixture.ts",
    "absence-guard",
    "e2e fixture mints Community and Enterprise licences for the deny tests",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise-agent-config-sections.test.ts",
    "absence-guard",
    "asserts no section when the module is absent or unlicensed",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise-agent-config-sections.ts",
    "plumbing",
    "agent-config section seam; the HiveMind source loads through the fail-closed loader",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise-loader.test.ts",
    "absence-guard",
    "asserts each loader fails closed",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise-persona-defaults.test.ts",
    "absence-guard",
    "asserts no persona contribution when the module is absent",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise-persona-defaults.ts",
    "plumbing",
    "persona defaults seam loading through the fail-closed loader",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise/hosts/hivemind-directory-entry.test.ts",
    "plumbing",
    "asserts the console directory row mapping the host object hands the Enterprise module",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise/hosts/hivemind-directory-entry.ts",
    "plumbing",
    "maps console directory rows to the seam contract's access directory entries for the host object",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise/hosts/hivemind-host.ts",
    "plumbing",
    "host object the Community console hands the Enterprise module",
  ],
  ["packages/admin-console/src/lib/server/enterprise/index.ts", "plumbing", "loader barrel"],
  [
    "packages/admin-console/src/lib/server/enterprise/loaders/hivemind-console-env.test.ts",
    "absence-guard",
    "Community boots with the module absent; an installed module with a bad environment stops boot",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise/loaders/hivemind-console-env.ts",
    "plumbing",
    "boot check that is a no-op when the module is absent",
  ],
  [
    "packages/admin-console/src/lib/server/enterprise/loaders/hivemind-console-server.ts",
    "plumbing",
    "fail-closed loader",
  ],
  ["packages/admin-console/src/lib/server/enterprise/loaders/hivemind-console.ts", "plumbing", "fail-closed loader"],
  [
    "packages/admin-console/src/lib/server/hivemind-abac-policies.test-support.ts",
    "absence-guard",
    "fake HiveMind module for the ABAC policy route tests",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-abac-policies.ts",
    "plumbing",
    "operator and loader helper for the ABAC policy route shells",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-service-auth.test.ts",
    "security-control",
    "covers service-token auth of the entitlement broker (D2)",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-service-auth.ts",
    "security-control",
    "service-token auth of the entitlement broker (D2)",
  ],
  [
    "packages/admin-console/src/lib/server/internal-license-entitlement.test.ts",
    "security-control",
    "keeps gateway and HiveMind broker auth separate (D2)",
  ],
  ["packages/admin-console/src/lib/server/license-features.test.ts", "plumbing", "licence flag key"],
  [
    "packages/platform-core/src/schemas/license-standing.test.ts",
    "absence-guard",
    "asserts the WebUI licence standing schema carries no HiveMind feature key or wiki route",
  ],
  [
    "packages/admin-console/src/lib/server/raw-error-logging.guard.test.ts",
    "security-control",
    "lists the migration runner in the raw-error logging guard",
  ],
  [
    "packages/admin-console/src/lib/server/subject-lookup-sites.test.ts",
    "absence-guard",
    "asserts the subject candidate lookups the HiveMind host object hands the Enterprise module are issuer-specific",
  ],
  [
    "packages/admin-console/src/lib/server/startup-tasks.ts",
    "plumbing",
    "fatal boot task for the installed module's configuration and the startup identity source backfill task",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-identity-source-backfill.ts",
    "plumbing",
    "startup task that reaches the installed module's identity source backfill through the fail-closed loader",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-identity-source-backfill.test.ts",
    "plumbing",
    "covers the startup identity source backfill task, including the absent-module skip",
  ],
  [
    "packages/admin-console/src/lib/server/audit.ts",
    "plumbing",
    "counts-only system audit row for the startup identity source backfill",
  ],
  [
    "packages/admin-console/src/lib/server/wiki-community-deny.test.ts",
    "absence-guard",
    "asserts Community is denied the wiki",
  ],
  [
    "packages/admin-console/src/lib/server/wiki-entitlement.test.ts",
    "absence-guard",
    "asserts the wiki needs the licence flag",
  ],
  [
    "packages/admin-console/src/lib/server/wiki-entitlement.ts",
    "plumbing",
    "licence flag key and refusal copy for the wiki",
  ],
  [
    "packages/admin-console/src/lib/server/wiki-layout-access.test.ts",
    "absence-guard",
    "asserts the wiki layout denies without the flag",
  ],
  ["packages/admin-console/src/lib/server/wiki-route.test.ts", "absence-guard", "asserts wiki routes fail closed"],
  ["packages/admin-console/src/lib/server/wiki-route.ts", "plumbing", "route shell helper for the wiki seam"],
  ["packages/admin-console/src/lib/sidebar-nav.test.ts", "absence-guard", "asserts wiki nav needs Enterprise"],
  [
    "packages/admin-console/src/lib/utils/gateway-ops-display.test.ts",
    "absence-guard",
    "asserts the Community copy marks HiveMind Enterprise-only",
  ],
  [
    "packages/admin-console/src/lib/utils/gateway-ops-display.ts",
    "plumbing",
    "edition copy naming HiveMind as Enterprise-only",
  ],
  [
    "packages/admin-console/src/routes/api/v1/foreign-tenant-a-l.security.test.ts",
    "absence-guard",
    "leaves the HiveMind policy routes to their own foreign-tenant tests",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/+server.ts",
    "plumbing",
    "ABAC policy collection route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/+server.ts",
    "plumbing",
    "ABAC policy item route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/revocation/+server.ts",
    "plumbing",
    "ABAC policy revocation route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/revocation/server.test.ts",
    "absence-guard",
    "asserts the revocation route fails closed",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/server.test.ts",
    "absence-guard",
    "asserts the item route fails closed",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/suspension/+server.ts",
    "plumbing",
    "ABAC policy suspension route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/[id]/suspension/server.test.ts",
    "absence-guard",
    "asserts the suspension route fails closed",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/abac-policies/server.test.ts",
    "absence-guard",
    "asserts the collection route fails closed without the Enterprise package",
  ],
  ["packages/admin-console/src/routes/api/v1/session-access-a-l.security.test.ts", "absence-guard", "edition gating"],
  [
    "packages/admin-console/src/routes/internal/v1/gateway/subject-identity/resolutions/+server.ts",
    "plumbing",
    "resolve_subject_identity seam (D4)",
  ],
  [
    "packages/admin-console/src/routes/internal/v1/gateway/subject-identity/resolutions/server.test.ts",
    "absence-guard",
    "asserts the resolve route fails closed",
  ],
  [
    "packages/admin-console/src/routes/internal/v1/hivemind/entitlement/+server.ts",
    "plumbing",
    "internal entitlement broker route (D2)",
  ],
  [
    "packages/admin-console/src/lib/server/error-envelope-http.test.ts",
    "security-control",
    "covers the house error envelope on the HiveMind internal route",
  ],
  [
    "packages/admin-console/src/lib/server/request-path.test.ts",
    "security-control",
    "covers the guard on the HiveMind internal route prefix",
  ],
  [
    "packages/admin-console/src/routes/internal/v1/hivemind/entitlement/server.test.ts",
    "security-control",
    "covers the entitlement broker auth (D2)",
  ],
  [
    "packages/admin-console/src/routes/internal/v1/hivemind/entitlement/caller.security.test.ts",
    "security-control",
    "proves the entitlement broker accepts only its own service token and refuses the gateway token",
  ],
  [
    "packages/admin-console/src/routes/wiki/+layout.server.ts",
    "plumbing",
    "wiki layout shell gating on the licence flag",
  ],
  [
    "packages/admin-console/src/routes/wiki/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  ["packages/admin-console/src/routes/wiki/+page.svelte", "plumbing", "wiki route shell over the fail-closed loader"],
  [
    "packages/admin-console/src/routes/wiki/activity/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/activity/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/audit/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/audit/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/graph/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/graph/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/lab/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/lab/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/librarian/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/librarian/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/retrieval/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/retrieval/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/runtime/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/runtime/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/runtime/page.server.test.ts",
    "absence-guard",
    "asserts the Runtime participation action refuses Community, unlicensed and unauthenticated callers",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/sessions/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/operations/sessions/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/overview/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/overview/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/page/[page]/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/page/[page]/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/policy/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/policy/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/review/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/review/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/[candidateId]/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/[candidateId]/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/intake/+page.server.ts",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/source-compiler/intake/+page.svelte",
    "plumbing",
    "wiki route shell over the fail-closed loader",
  ],
  [
    "packages/admin-console/src/routes/wiki/wiki-form-actions.test.ts",
    "absence-guard",
    "asserts every wiki page load and form action refuses Community and unlicensed consoles before the module runs",
  ],
  [
    "packages/admin-console/src/routes/wiki/wiki-route-shells.test.ts",
    "absence-guard",
    "asserts every wiki route is a gated shell",
  ],
  ["packages/admin-console/src/runtime-env.ts", "plumbing", "HIVEMIND_SERVICE_TOKEN for the entitlement broker (D2)"],
  [
    "packages/admin-console/src/security/built-server.test-support.ts",
    "security-control",
    "strips HIVEMIND_ env from the built-server test process",
  ],
  ["packages/admin-console/src/test-setup.ts", "security-control", "test isolation drops HIVEMIND_DATABASE_URL"],
  [
    "packages/admin-console/tsconfig.json",
    "plumbing",
    "keeps the HiveMind route test support out of the app type check",
  ],
  [
    "packages/admin-console/test-support/hivemind-server-host.ts",
    "plumbing",
    "re-exports the host for the Enterprise tests",
  ],
  ["packages/desktop-oidc/tests/edition_source_guard.rs", "absence-guard", "Rust edition source guard"],
  ["packages/ellmgate-engine/README.md", "doc", "documents that the engine writes no hiveMind block"],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/assets/tools/hive-mind-search.txt",
    "tool-seam",
    "advertised catalogue description of the hive_mind_search tool; the Enterprise engine executes the tool",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/agent.rs",
    "tool-seam",
    "hive_mind_search permission defaults; the Enterprise engine executes the tool",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/provision/transform_tests.rs",
    "absence-guard",
    "asserts the transform writes no hiveMind block",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/provision/write_tests.rs",
    "absence-guard",
    "asserts the signed file carries no top-level hiveMind block",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/prompt/turn.rs",
    "tool-seam",
    "adds the hive_mind_search definitions to each turn's tools; the Enterprise engine executes the tool",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/tool_catalog.rs",
    "tool-seam",
    "hive_mind_search tool entry; the Enterprise engine executes the tool through the tool seam",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/src/tools/mod.rs",
    "tool-seam",
    "hive_mind_search tool wiring; unknown tools go to the Enterprise tool seam",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/tests/edition_source_guard.rs",
    "absence-guard",
    "Rust edition source guard",
  ],
  [
    "packages/ellmgate-engine/crates/ellmgate-engine/tests/embedded_assets_integrity.rs",
    "tool-seam",
    "integrity list includes the hive-mind-search asset",
  ],
  ["packages/gateway/README.md", "doc", "documents the wiki seam and the Enterprise-only roles"],
  ["packages/gateway/crates/core/src/migration_bands.rs", "plumbing", "Enterprise migration band label and its tests"],
  [
    "packages/gateway/migrations/0020_rls_break_glass_core_tables.sql",
    "migration",
    "applied gateway migration; never edited",
  ],
  ["packages/gateway/tests/edition_source_guard.rs", "absence-guard", "Rust edition source guard"],
  ["packages/platform-core/README.md", "doc", "package map and the orchestrator prompt note"],
  [
    "packages/platform-core/src/internal-api/gateway-identity.ts",
    "plumbing",
    "names the HiveMind entitlement broker route in the internal contract",
  ],
  ["packages/platform-core/src/internal-api/route.ts", "plumbing", "names HiveMind as an internal caller"],
  [
    "packages/gateway/src/admin/contract_fixture_checks_tests.rs",
    "plumbing",
    "contract check names the HiveMind entitlement route the gateway never calls",
  ],
  [
    "packages/platform-core/test/fixtures/internal-api/console-gateway.exchanges.json",
    "plumbing",
    "example exchange for the HiveMind entitlement route",
  ],
  [
    "packages/platform-core/test/fixtures/internal-api/console-gateway.routes.json",
    "plumbing",
    "generated catalogue lists the HiveMind entitlement route",
  ],
  [
    "packages/platform-core/test/fixtures/internal-api/console-gateway.schema.json",
    "plumbing",
    "generated JSON Schema for the HiveMind entitlement route",
  ],
  [
    "packages/platform-core/src/enterprise-contracts/gateway-request-log.ts",
    "absence-guard",
    "contract flags asserting HiveMind stays Enterprise-only",
  ],
  [
    "packages/platform-core/src/enterprise-contracts/hivemind-console-server.ts",
    "plumbing",
    "types-only seam contract",
  ],
  ["packages/platform-core/src/enterprise-contracts/hivemind-console.ts", "plumbing", "types-only seam contract"],
  [
    "packages/platform-core/src/enterprise-contracts/hivemind-contracts.test.ts",
    "absence-guard",
    "asserts the contracts stay types-only",
  ],
  ["packages/platform-core/src/enterprise-contracts/hivemind-courier.ts", "plumbing", "types-only seam contract"],
  ["packages/platform-core/src/enterprise-contracts/hivemind-knowledge.ts", "plumbing", "types-only seam contract"],
  ["packages/platform-core/src/schemas/license-access.test.ts", "plumbing", "licence flag defaults per tier"],
  ["packages/platform-core/src/schemas/license-edition-flags.test.ts", "plumbing", "licence flag key"],
  ["packages/platform-core/src/schemas/license.ts", "plumbing", "licence flag key and nav entry"],
  [
    "packages/platform-core/src/testing/secret-scan-corpus-allowlist.ts",
    "security-control",
    "secret-scan allowlist for an Enterprise file",
  ],
  [
    "packages/platform-core/test/orchestrator-prompt.test.ts",
    "absence-guard",
    "asserts the Community prompt has no HiveMind tools",
  ],
  ["packages/platform-log-rs/tests/edition_source_guard.rs", "absence-guard", "Rust edition source guard"],
  ["packages/webdocs/src/content/docs/platform/glossary.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/platform/platform-overview.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/admin-console/departments.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/admin-console/getting-started.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/admin-console/memory-and-context.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/enterprise/index.mdx", "doc", "public docs page (D6)"],
  ["packages/webdocs/src/content/docs/platform/licensing-and-activation.mdx", "doc", "public docs page (D6)"],
  ["packages/webui/README.md", "doc", "documents that the Community WebUI has no HiveMind behaviour"],
  [
    "packages/webui/test/enterprise-seam.test.ts",
    "absence-guard",
    "asserts the Community WebUI source names no HiveMind behaviour",
  ],
  ["sdks/vscode/src/enterprise/engine-status.test.ts", "plumbing", "licence feature flags in a status fixture"],
  [
    "packages/admin-console/src/lib/server/activation-contract.test.ts",
    "plumbing",
    "asserts the HiveMind licence flag in the activation contract fixtures",
  ],
  [
    "packages/admin-console/src/routes/wiki/layout.server.test.ts",
    "absence-guard",
    "asserts the wiki shell refuses Community and unlicensed consoles",
  ],
  [
    "packages/gateway/crates/core/src/entitlement_tests.rs",
    "plumbing",
    "entitlement token vectors carry the licence module key",
  ],
  [
    "packages/repo-guard/baseline/banned-shell.json",
    "plumbing",
    "guard baseline records findings by path, including ee/hivemind",
  ],
  [
    "packages/repo-guard/baseline/banned-ts.json",
    "plumbing",
    "guard baseline records findings by path, including ee/hivemind",
  ],
  [
    "packages/repo-guard/baseline/secrets.json",
    "plumbing",
    "guard baseline records findings by path, including ee/hivemind",
  ],
  [
    "packages/repo-guard/src/rules/editions.test.ts",
    "absence-guard",
    "edition rule fixtures name the Enterprise HiveMind package",
  ],
  [
    "packages/engine-api-rs/tests/fixtures/EventFrame.usage_status.json",
    "plumbing",
    "engine event contract fixture; the licence summary lists the HiveMind feature flag",
  ],
  [
    "packages/sdk/contract/v1/fixtures/EventFrame.usage.status.changed.json",
    "plumbing",
    "engine event contract fixture; the licence summary lists the HiveMind feature flag",
  ],
  [
    "packages/admin-console/src/lib/server/hivemind-jobs.ts",
    "plumbing",
    "Courier job route shell over the fail-closed Enterprise loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/jobs/[jobId]/+server.ts",
    "plumbing",
    "Courier job route shell over the fail-closed Enterprise loader",
  ],
  [
    "packages/admin-console/src/routes/api/v1/hivemind/jobs/[jobId]/server.test.ts",
    "absence-guard",
    "asserts the Courier job route fails closed without the Enterprise package",
  ],
  [
    "packages/engine-config-rs/config.v2.schema.json",
    "plumbing",
    "generated managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/fixtures/console-logging.golden.json",
    "plumbing",
    "golden managed config written by the console builder for the logging contract test: the closed extensions section declares the optional Enterprise hiveMind block, as in bootstrap.v2.json",
  ],
  [
    "packages/engine-config-rs/fixtures/bootstrap.v2.json",
    "plumbing",
    "shared fixture for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/fixtures/managed-config.v2.invalid.json",
    "plumbing",
    "shared refusal fixture for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/fixtures/managed-config.v2.json",
    "plumbing",
    "shared fixture for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/src/lib.rs",
    "plumbing",
    "re-exports the typed managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/src/runtime_sections.rs",
    "plumbing",
    "typed managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/src/schema_sections.rs",
    "plumbing",
    "schema generator for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/tests/fixtures.rs",
    "plumbing",
    "fixture tests for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/engine-config-rs/tests/schema.rs",
    "plumbing",
    "schema tests for the managed config wire contract: the optional Enterprise hiveMind block accepts only the enabled and mandatory participation modes",
  ],
  [
    "packages/platform-core/src/config/managed-config-v2-sections.ts",
    "plumbing",
    "Zod managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
  [
    "packages/platform-core/src/config/managed-config-v2.test.ts",
    "plumbing",
    "tests for the managed config wire contract: the closed extensions section declares the optional Enterprise hiveMind block so a Community engine accepts a signed config from an Enterprise console",
  ],
]

export const KEEP: readonly KeepEntry[] = [...BASE_KEEP, ...CONSOLE_ROLES_KEEP, ...PUBLIC_DOCS_KEEP]
