export type ExceptionCategory = "marketing" | "licence-wire" | "applied-migration"

export type AbsenceException = readonly [file: string, category: ExceptionCategory, reason: string]

const MARKETING: readonly AbsenceException[] = [
  [
    "packages/platform-core/src/pricing/ellmgate-pricing.ts",
    "marketing",
    "public pricing catalogue and FAQ name the wiki as an Enterprise offering",
  ],
  ["packages/platform-core/src/pricing/ellmgate-pricing.test.ts", "marketing", "asserts the public pricing FAQ text"],
  [
    "packages/website/src/data/features.ts",
    "marketing",
    "public feature comparison names the wiki in the Enterprise edition",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/departments.mdx",
    "marketing",
    "public docs name the Enterprise wiki department scopes as coming soon",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/getting-started.mdx",
    "marketing",
    "public docs announce the Enterprise wiki pages as coming soon",
  ],
  [
    "packages/webdocs/src/content/docs/admin-console/memory-and-context.mdx",
    "marketing",
    "public docs point shared organisation knowledge to the Enterprise wiki, coming soon",
  ],
  [
    "packages/webdocs/src/content/docs/enterprise/index.mdx",
    "marketing",
    "public Enterprise Edition overview lists the wiki as coming soon",
  ],
  [
    "packages/webdocs/src/content/docs/platform/glossary.mdx",
    "marketing",
    "public glossary entry names the Enterprise wiki as coming soon",
  ],
  [
    "packages/webdocs/src/content/docs/platform/licensing-and-activation.mdx",
    "marketing",
    "public edition table lists the wiki in the Enterprise edition",
  ],
  [
    "packages/webdocs/src/content/docs/platform/platform-overview.mdx",
    "marketing",
    "public platform overview lists the wiki among Enterprise capabilities",
  ],
  [
    "packages/webdocs/src/content/docs/webui/chat.mdx",
    "marketing",
    "public chat guide announces the Enterprise wiki as coming soon",
  ],
  ["README.md", "marketing", "product summary lists the wiki among Enterprise Edition capabilities"],
  ["CHANGELOG.md", "marketing", "release note lists the wiki among Enterprise Edition capabilities"],
]

const LICENCE_WIRE: readonly AbsenceException[] = [
  [
    "packages/admin-console/src/lib/license-summary.ts",
    "licence-wire",
    "licence page groups every signed licence feature key, including the wiki key, which it shows as coming soon",
  ],
  [
    "packages/admin-console/src/lib/license-summary.test.ts",
    "licence-wire",
    "asserts the licence page shows the signed wiki feature key as coming soon",
  ],
  [
    "packages/platform-core/src/schemas/license.ts",
    "licence-wire",
    "licence feature key issued in signed licences by the activation server; renaming it needs an activation server change",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/activate-community.json",
    "licence-wire",
    "activation server wire capture; its licence features carry the signed feature key",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/activate.json",
    "licence-wire",
    "activation server wire capture; its licence features carry the signed feature key",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/egt-vector.json",
    "licence-wire",
    "signed entitlement token test vector from the activation server; any edit breaks the signature",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/entitlement-token.json",
    "licence-wire",
    "signed entitlement token capture from the activation server; any edit breaks the signature",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/heartbeat.json",
    "licence-wire",
    "activation server wire capture; its licence features carry the signed feature key",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/status.json",
    "licence-wire",
    "activation server wire capture; its licence features carry the signed feature key",
  ],
  [
    "packages/admin-console/src/lib/server/activation-contract-fixtures/wire-schemas.json",
    "licence-wire",
    "activation server wire schema capture; the licence feature schema names the signed feature key",
  ],
]

const LICENCE_WIRE_TESTS: readonly AbsenceException[] = []

const APPLIED_MIGRATIONS: readonly AbsenceException[] = [
  [
    "packages/gateway/migrations/0020_rls_break_glass_core_tables.sql",
    "applied-migration",
    "applied gateway migration; sqlx stores a checksum of the whole file, so editing it fails boot on every migrated database",
  ],
]

export const EXCEPTIONS: readonly AbsenceException[] = [
  ...MARKETING,
  ...LICENCE_WIRE,
  ...LICENCE_WIRE_TESTS,
  ...APPLIED_MIGRATIONS,
]
