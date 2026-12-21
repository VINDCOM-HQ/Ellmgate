import { beforeEach, describe, expect, mock, test } from "bun:test"
import { is, SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { License } from "@vindcom/platform-core/schemas/license"
import type {
  SecurityConfigPackInput,
  SecurityPoliciesConsoleModule,
} from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const dialect = new PgDialect()

type Row = Record<string, unknown>

function decodeWrittenRow(values: Row): Row {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      is(value, SQL) ? JSON.parse(String(dialect.sqlToQuery(value).params[0])) : value,
    ]),
  )
}

let databaseCalls = 0
let fakeDatabase: unknown = null

mock.module("#db", () => ({
  db: () => {
    databaseCalls += 1
    if (!fakeDatabase) throw new Error("Database access was not expected")
    return fakeDatabase
  },
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

let licenseFeatures: License.Features = License.DEFAULT_FEATURES.enterprise

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: licenseFeatures }),
  hasLicenseFeature: (ctx: { features: License.Features }, feature: License.FeatureFlagKey) =>
    License.hasFeature(ctx.features, feature),
}))

let editionPresent = true
const packInputs: SecurityConfigPackInput[] = []

const passThroughPolicies: Pick<SecurityPoliciesConsoleModule, "applyConfigPackSection"> = {
  applyConfigPackSection: async (input, host) => {
    packInputs.push(input)
    return host.applySecurityRow(input.tenantId, input.data)
  },
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadOptionalSecurityPolicies: async () => (editionPresent ? passThroughPolicies : null),
}))

function singletonDatabase(initial: Row | null) {
  const state: { stored: Row | null; written: Row[] } = { stored: initial, written: [] }
  const select = () => ({
    from: () => ({ where: () => ({ limit: async () => (state.stored ? [state.stored] : []) }) }),
  })
  const tx = {
    select,
    update: () => ({
      set: (values: Row) => ({
        where: () => ({
          returning: async () => {
            state.written.push(decodeWrittenRow(values))
            state.stored = { ...state.stored, ...values }
            return [state.stored]
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          state.written.push(decodeWrittenRow(values))
          state.stored = values
          return [values]
        },
      }),
    }),
  }
  return { state, database: { select, transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx) } }
}

function collectionDatabase(initial: Row[]) {
  const state: { rows: Row[]; written: Row[] } = { rows: initial, written: [] }
  const select = () => ({ from: () => ({ where: async () => state.rows }) })
  const tx = {
    select,
    delete: () => ({
      where: async () => {
        state.rows = []
      },
    }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          state.written.push(decodeWrittenRow(values))
          state.rows = [...state.rows, values]
          return [{ id: `row-${state.rows.length}` }]
        },
      }),
    }),
  }
  return { state, database: { select, transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx) } }
}

const { applyPack, assemblePack, ADVISOR_SECTION_UNLICENSED_NOTE, SECURITY_SECTION_UNLICENSED_NOTE } = await import(
  "./config-pack"
)

const SOURCE = "a0000000-0000-1000-8000-000000000001"
const TARGET = "c0000000-0000-1000-8000-000000000002"
const exportMeta = { name: "Portable", description: "", exportedBy: "admin@example.com" }
const WEBHOOK = "https://collector.example/services/collector?token=hec-secret-value"

const packMeta = `
version: 1
meta:
  name: Hand written pack
  description: ""
  exportedAt: 2026-10-01T00:00:00.000Z
  exportedBy: admin@example.com
`

function securityRow(overrides: Row = {}): Row {
  return {
    id: "b0000000-0000-1000-8000-000000000001",
    tenantId: SOURCE,
    enabled: true,
    secretScanning: { enabled: true, action: "redact" },
    injectionDetection: { enabled: true, action: "warn", sensitivity: "medium" },
    vulnerabilityScanning: { enabled: true, action: "audit" },
    canaryTokens: { enabled: false },
    allowlist: ["allowed-token", "example-key"],
    customPatterns: [],
    termMasking: { enabled: false, terms: [] },
    pciProtection: { enabled: false, action: "redact", validateLuhn: true },
    piiProtection: { enabled: false, action: "redact" },
    shadowAiDiscovery: { enabled: false, scanIntervalMinutes: 30 },
    storeTraceSpans: false,
    allowOpenTelemetryExport: false,
    allowOperationalLogExport: true,
    allowObservabilityContentAccess: false,
    siemExportEnabled: true,
    siemExportWebhookUrl: WEBHOOK,
    siemExportIntervalMinutes: 120,
    redactToolOutputSecrets: true,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    ...overrides,
  }
}

const PORTABLE_SECURITY = {
  allowlist: ["allowed-token", "example-key"],
  storeTraceSpans: false,
  allowOperationalLogExport: true,
  siemExportEnabled: true,
  siemExportIntervalMinutes: 120,
}

beforeEach(() => {
  databaseCalls = 0
  fakeDatabase = null
  licenseFeatures = License.DEFAULT_FEATURES.enterprise
  editionPresent = true
  packInputs.length = 0
})

describe("security config pack section carries every portable setting", () => {
  test("export carries the portable settings and never the SIEM webhook URL", async () => {
    fakeDatabase = singletonDatabase(securityRow()).database
    const yaml = await assemblePack(SOURCE, ["securityConfig"], exportMeta)

    expect(yaml).not.toContain("siemExportWebhookUrl")
    expect(yaml).not.toContain("hec-secret-value")
    expect(yaml).not.toContain("collector.example")
    for (const key of Object.keys(PORTABLE_SECURITY)) expect(yaml).toContain(`${key}:`)
  })

  test("export then import into a fresh tenant reproduces every portable setting", async () => {
    fakeDatabase = singletonDatabase(securityRow()).database
    const yaml = await assemblePack(SOURCE, ["securityConfig"], exportMeta)

    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written[0]).toMatchObject({ ...PORTABLE_SECURITY, tenantId: TARGET })
    expect(target.state.written[0]).not.toHaveProperty("siemExportWebhookUrl")
  })

  test("import ignores a webhook URL written into a pack and keeps the target's own destination", async () => {
    const yaml = `${packMeta}
securityConfig:
  siemExportEnabled: true
  siemExportWebhookUrl: ${WEBHOOK}
`
    const targetUrl = "https://siem.target.example/ingest"
    const target = singletonDatabase(securityRow({ tenantId: TARGET, siemExportWebhookUrl: targetUrl }))
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
    expect(target.state.written[0]).not.toHaveProperty("siemExportWebhookUrl")
    expect(target.state.stored?.siemExportWebhookUrl).toBe(targetUrl)
  })

  test("a pack exported before these settings were carried imports the platform defaults", async () => {
    const yaml = `${packMeta}
securityConfig:
  enabled: true
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig?.errors).toEqual([])
    expect(target.state.written[0]).toMatchObject({
      allowlist: [],
      storeTraceSpans: true,
      allowOperationalLogExport: false,
      siemExportEnabled: false,
      siemExportIntervalMinutes: 60,
    })
  })

  test.each([
    ["an out of range SIEM interval", "siemExportIntervalMinutes: 5", "siemExportIntervalMinutes"],
    ["an allowlist that is not a list", "allowlist: allowed-token", "allowlist"],
    ["a non-boolean trace span setting", 'storeTraceSpans: "no"', "storeTraceSpans"],
  ])("rejects %s without writing anything", async (_label, line, field) => {
    const yaml = `${packMeta}
securityConfig:
  ${line}
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig?.created).toBe(0)
    expect(results.securityConfig?.updated).toBe(0)
    expect(results.securityConfig?.errors).toHaveLength(1)
    expect(results.securityConfig?.errors[0]).toContain(field)
    expect(target.state.written).toEqual([])
  })
})

describe("security config pack section in Community and with retired fields", () => {
  test("a Community import skips the security section, writes nothing and says why", async () => {
    licenseFeatures = License.DEFAULT_FEATURES.community
    const yaml = `${packMeta}
securityConfig:
  enabled: true
  secretScanning:
    enabled: true
    action: block
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig).toEqual({
      created: 0,
      updated: 0,
      skipped: 1,
      errors: [],
      notes: [
        "Security policies require an Enterprise license. The security section was skipped and nothing was imported.",
      ],
    })
    expect(target.state.written).toEqual([])
    expect(target.state.stored).toBeNull()
  })

  test("a licensed import skips the security section and writes nothing when the Enterprise module is absent", async () => {
    editionPresent = false
    const yaml = `${packMeta}
securityConfig:
  enabled: true
  piiProtection:
    enabled: true
    action: block
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig).toEqual({
      created: 0,
      updated: 0,
      skipped: 1,
      errors: [],
      notes: [SECURITY_SECTION_UNLICENSED_NOTE],
    })
    expect(target.state.written).toEqual([])
  })

  test("a licensed import hands the section and the tenant licence to the Enterprise module", async () => {
    const yaml = `${packMeta}
securityConfig:
  enabled: true
`
    fakeDatabase = singletonDatabase(null).database
    await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")
    expect(packInputs).toEqual([
      { tenantId: TARGET, licence: { features: License.DEFAULT_FEATURES.enterprise }, data: { enabled: true } },
    ])
  })

  test("export never carries the retired vulnerability scanning setting", async () => {
    fakeDatabase = singletonDatabase(
      securityRow({ vulnerabilityScanning: { enabled: true, action: "block" } }),
    ).database
    const yaml = await assemblePack(SOURCE, ["securityConfig"], exportMeta)
    expect(yaml).not.toContain("vulnerabilityScanning")
  })

  test("an old pack that still carries vulnerability scanning imports and drops the field", async () => {
    const yaml = `${packMeta}
securityConfig:
  enabled: true
  vulnerabilityScanning:
    enabled: true
    action: block
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["securityConfig"], "overwrite")

    expect(results.securityConfig).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written[0]).not.toHaveProperty("vulnerabilityScanning")
  })
})

describe("advisor config pack section requires the advisor licence", () => {
  const advisorYaml = `${packMeta}
advisorConfig:
  enabled: true
  sensitivity: strict
`

  test("an import without the advisor feature skips the section, writes nothing and says why", async () => {
    licenseFeatures = { ...License.DEFAULT_FEATURES.enterprise, advisor: false }
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, advisorYaml, ["advisorConfig"], "overwrite")

    expect(results.advisorConfig).toEqual({
      created: 0,
      updated: 0,
      skipped: 1,
      errors: [],
      notes: [ADVISOR_SECTION_UNLICENSED_NOTE],
    })
    expect(target.state.written).toEqual([])
  })

  test("a Community import skips the advisor section", async () => {
    licenseFeatures = License.DEFAULT_FEATURES.community
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, advisorYaml, ["advisorConfig"], "overwrite")
    expect(results.advisorConfig?.skipped).toBe(1)
    expect(target.state.written).toEqual([])
  })

  test("an import with the advisor feature writes the settings", async () => {
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(TARGET, advisorYaml, ["advisorConfig"], "overwrite")
    expect(results.advisorConfig).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written[0]).toMatchObject({ tenantId: TARGET, enabled: true, sensitivity: "strict" })
  })
})

describe("persona pack section carries the specialty", () => {
  const persona = (overrides: Row = {}): Row => ({
    id: "d0000000-0000-1000-8000-000000000001",
    tenantId: SOURCE,
    name: "reviewer",
    description: "Reviews",
    specialty: "security-review",
    mode: "subagent",
    prompt: "Review",
    color: null,
    hidden: false,
    modelStrategy: "inherit",
    model: null,
    routingRules: [],
    permission: {},
    enabled: true,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    ...overrides,
  })

  test("export then import keeps the specialty", async () => {
    fakeDatabase = collectionDatabase([persona(), persona({ name: "plain", specialty: null })]).database
    const yaml = await assemblePack(SOURCE, ["personas"], exportMeta)

    const target = collectionDatabase([])
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["personas"], "skip")

    expect(results.personas).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written[0]).toMatchObject({ name: "reviewer", specialty: "security-review" })
    expect(target.state.written[1]?.name).toBe("plain")
    expect(target.state.written[1]?.specialty ?? null).toBeNull()
  })

  test("rejects an over-long specialty for that persona only", async () => {
    const yaml = `${packMeta}
personas:
  - name: long
    mode: subagent
    prompt: P
    specialty: ${"s".repeat(129)}
  - name: fine
    mode: subagent
    prompt: P
    specialty: triage
`
    const target = collectionDatabase([])
    fakeDatabase = target.database
    const results = await applyPack(TARGET, yaml, ["personas"], "skip")

    expect(results.personas?.created).toBe(1)
    expect(results.personas?.errors).toHaveLength(1)
    expect(results.personas?.errors[0]).toStartWith("long:")
    expect(results.personas?.errors[0]).toContain("specialty")
    expect(target.state.written.map((row) => row.specialty)).toEqual(["triage"])
  })
})
