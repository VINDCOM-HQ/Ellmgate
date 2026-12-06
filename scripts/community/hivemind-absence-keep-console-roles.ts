import type { KeepEntry } from "./hivemind-absence-keep"

export const CONSOLE_ROLES_KEEP: readonly KeepEntry[] = [
  [
    "packages/admin-console/src/lib/built-in-roles.ts",
    "doc",
    "Knowledge Administrator built-in role description names the Enterprise HiveMind wiki and its licence requirement",
  ],
  [
    "packages/admin-console/src/lib/role-permission-catalogue.ts",
    "doc",
    "manage_knowledge permission label and help text name the Enterprise HiveMind wiki in the role editor catalogue",
  ],
  [
    "packages/admin-console/src/lib/console-page-access.ts",
    "security-control",
    "console page access map records why /wiki needs an Enterprise licence plus per-user ABAC",
  ],
  [
    "packages/admin-console/src/lib/console-page-access.test.ts",
    "absence-guard",
    "asserts the Global Reader cannot open the HiveMind review and audit queues",
  ],
  [
    "packages/admin-console/src/lib/enterprise-nav-gates.api.test.ts",
    "absence-guard",
    "mocks the fail-closed HiveMind console loader to prove the wiki API refuses without the licence",
  ],
  [
    "packages/admin-console/src/lib/enterprise-nav-gates.test-fixture.ts",
    "absence-guard",
    "lists every wiki route under the hiveMind licence feature so the nav gate tests cover them all",
  ],
  [
    "packages/admin-console/src/lib/enterprise-nav-gates.test.ts",
    "absence-guard",
    "mocks the fail-closed HiveMind console loader to prove the wiki pages refuse without the licence",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/wire-schemas.json",
    "plumbing",
    "activation server wire-schema fixture; licence features carry the HiveMind flag the server returns",
  ],
  [
    "packages/admin-console/src/lib/server/built-in-role-access.test.ts",
    "absence-guard",
    "names the HiveMind API routes the built-in roles must not reach without the knowledge permission",
  ],
  [
    "packages/admin-console/src/lib/server/console-page-gates.guard.test.ts",
    "absence-guard",
    "records why the HiveMind review queue page is gated by ABAC per reviewer",
  ],
  [
    "packages/admin-console/src/lib/server/console-route-inventory.test-support.ts",
    "absence-guard",
    "route inventory names the HiveMind ABAC policy and job caller guards so every console route is classified",
  ],
  [
    "packages/admin-console/src/lib/server/console-route-permissions.guard.test.ts",
    "absence-guard",
    "accepts requireHiveMindOperator as a route permission guard so no wiki route goes unchecked",
  ],
  [
    "packages/platform-core/src/schemas/license-wire-parity.test.ts",
    "plumbing",
    "licence wire parity test; the Enterprise tier features carry the hiveMind flag the activation server returns",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/users-and-roles.mdx",
    "doc",
    "public docs page for built-in roles and permissions; names the Enterprise HiveMind wiki permission",
  ],
]
