import { beforeEach, describe, expect, mock, test } from "bun:test"
import { is, SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"

const dialect = new PgDialect()

function decodeWrittenRow(values: Record<string, unknown>): Record<string, unknown> {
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

type Row = Record<string, unknown>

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

const { applyPack, assemblePack, isSectionKey, previewPack, SECTION_DESCRIPTORS, SECTION_KEYS } = await import(
  "./config-pack"
)

const packMeta = `
version: 1
meta:
  name: Legacy pack
  description: Legacy governance settings
  exportedAt: 2026-09-11T00:00:00.000Z
  exportedBy: admin@example.com
`

describe("unknown config pack sections", () => {
  beforeEach(() => {
    databaseCalls = 0
    fakeDatabase = null
  })

  test("are not supported keys or descriptors", () => {
    expect(SECTION_KEYS).not.toContain("hooks")
    expect(SECTION_DESCRIPTORS.map(({ key }) => key)).not.toContain("hooks")
    expect(isSectionKey("hooks")).toBe(false)
  })

  test("preview lists them as unknown and never imports them", () => {
    const preview = previewPack(`${packMeta}
hooks: []
personas: []
`)
    expect(preview.unknownSections).toEqual(["hooks"])
    expect(preview.sections.personas).toBeDefined()
  })
})

describe("removed formatters section", () => {
  const legacyFormattersPack = `${packMeta}
formatters:
  - name: prettier
    command: [npx, prettier, --write, $FILE]
    extensions: [.ts]
    environment: {}
    disabled: false
webSearch:
  mode: blocklist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: []
  enabled: true
`

  beforeEach(() => {
    databaseCalls = 0
    fakeDatabase = null
  })

  test("is no longer a supported key or descriptor", () => {
    expect(SECTION_KEYS).not.toContain("formatters")
    expect(SECTION_DESCRIPTORS.map(({ key }) => key)).not.toContain("formatters")
    expect(isSectionKey("formatters")).toBe(false)
  })

  test("preview of an older pack lists formatters as skipped instead of failing", () => {
    const preview = previewPack(legacyFormattersPack)

    expect(preview.unknownSections).toEqual(["formatters"])
    expect(Object.keys(preview.sections)).toEqual(["webSearch"])
  })

  test("import of an older pack succeeds and ignores formatters", async () => {
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const selected = ["formatters", "webSearch"].filter(isSectionKey)
    const results = await applyPack("c0000000-0000-1000-8000-000000000002", legacyFormattersPack, selected, "overwrite")

    expect(Object.keys(results)).toEqual(["webSearch"])
    expect(results.webSearch).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written).toHaveLength(1)
    expect(target.state.written[0]).not.toHaveProperty("command")
  })
})

describe("removed branding section", () => {
  const legacyBrandingPack = `${packMeta}
branding:
  appName: Acme AI
  logoLight: data:image/png;base64,AAAA
  customCss: "body { color: red }"
webSearch:
  mode: blocklist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: []
  enabled: true
`

  beforeEach(() => {
    databaseCalls = 0
    fakeDatabase = null
  })

  test("is no longer a supported key or descriptor", () => {
    expect(SECTION_KEYS).not.toContain("branding")
    expect(SECTION_DESCRIPTORS.map(({ key }) => key)).not.toContain("branding")
    expect(isSectionKey("branding")).toBe(false)
  })

  test("preview of an older pack lists branding as skipped instead of failing", () => {
    const preview = previewPack(legacyBrandingPack)

    expect(preview.unknownSections).toEqual(["branding"])
    expect(Object.keys(preview.sections)).toEqual(["webSearch"])
  })

  test("import of an older pack succeeds and ignores branding", async () => {
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const selected = ["branding", "webSearch"].filter(isSectionKey)
    const results = await applyPack("c0000000-0000-1000-8000-000000000002", legacyBrandingPack, selected, "overwrite")

    expect(Object.keys(results)).toEqual(["webSearch"])
    expect(results.webSearch).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written).toHaveLength(1)
    expect(target.state.written[0]).not.toHaveProperty("appName")
    expect(target.state.written[0]).not.toHaveProperty("customCss")
  })
})

describe("removed experimental section", () => {
  const legacyExperimentalPack = `${packMeta}
experimentalConfig:
  batchTool: true
  mcpTimeout: 30000
  primaryTools: [bash]
  disablePasteSummary: true
  harness:
    enabled: true
    auto_activation_threshold: 3
    max_sprints: 5
    max_evaluator_retries: 2
    evaluator_run_tests: true
    evaluator_test_command: bun test
webSearch:
  mode: blocklist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: []
  enabled: true
`

  beforeEach(() => {
    databaseCalls = 0
    fakeDatabase = null
  })

  test("is no longer a supported key or descriptor", () => {
    expect(SECTION_KEYS).not.toContain("experimentalConfig")
    expect(SECTION_DESCRIPTORS.map(({ key }) => key)).not.toContain("experimentalConfig")
    expect(isSectionKey("experimentalConfig")).toBe(false)
  })

  test("preview of an older pack lists the experimental section as skipped instead of failing", () => {
    const preview = previewPack(legacyExperimentalPack)

    expect(preview.unknownSections).toEqual(["experimentalConfig"])
    expect(Object.keys(preview.sections)).toEqual(["webSearch"])
  })

  test("import of an older pack succeeds and ignores the experimental section", async () => {
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const selected = ["experimentalConfig", "webSearch"].filter(isSectionKey)
    const results = await applyPack(
      "c0000000-0000-1000-8000-000000000003",
      legacyExperimentalPack,
      selected,
      "overwrite",
    )

    expect(Object.keys(results)).toEqual(["webSearch"])
    expect(results.webSearch).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written).toHaveLength(1)
    expect(target.state.written[0]).not.toHaveProperty("batchTool")
    expect(target.state.written[0]).not.toHaveProperty("harness")
  })
})

describe("web search config pack section", () => {
  const tenantId = "a0000000-0000-1000-8000-000000000001"
  const exportMeta = { name: "Web access", description: "Search index", exportedBy: "admin@example.com" }

  beforeEach(() => {
    databaseCalls = 0
    fakeDatabase = null
  })

  test("carries the policy through export then import without any search index field", async () => {
    const source = singletonDatabase({
      id: "b0000000-0000-1000-8000-000000000001",
      tenantId,
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: ["gambling"],
      allowedDomains: [],
      enabled: true,
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
      updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    })
    fakeDatabase = source.database
    const yaml = await assemblePack(tenantId, ["webSearch"], exportMeta)

    expect(yaml).not.toContain("searchBackend")
    expect(yaml).not.toContain("searxngUrl")
    expect(yaml).not.toContain("createdAt")

    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack("c0000000-0000-1000-8000-000000000002", yaml, ["webSearch"], "overwrite")

    expect(results.webSearch).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written).toHaveLength(1)
    expect(target.state.written[0]).toMatchObject({
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: ["gambling"],
      enabled: true,
      tenantId: "c0000000-0000-1000-8000-000000000002",
    })
  })

  test.each([
    ["an organisation SearXNG index", "searxng", '"http://searxng.internal:8080"'],
    ["the built-in index", "native", "null"],
    ["an unknown index", "byo", '""'],
  ])("silently ignores %s named in an older pack", async (_label, searchBackend, searxngUrl) => {
    const yaml = `${packMeta}
webSearch:
  mode: allowlist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: [docs.rs]
  enabled: true
  searchBackend: ${searchBackend}
  searxngUrl: ${searxngUrl}
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    const results = await applyPack(tenantId, yaml, ["webSearch"], "overwrite")

    expect(results.webSearch).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(target.state.written[0]).toMatchObject({ mode: "allowlist", allowedDomains: ["docs.rs"] })
    expect(target.state.written[0]).not.toHaveProperty("searchBackend")
    expect(target.state.written[0]).not.toHaveProperty("searxngUrl")
  })

  test("imports a pack exported before the newer web access settings existed with safe defaults", async () => {
    const yaml = `${packMeta}
webSearch:
  mode: blocklist
  blockedDomains: [example.com]
  blockedCategories: []
  allowedDomains: []
  enabled: true
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    await applyPack(tenantId, yaml, ["webSearch"], "overwrite")

    expect(target.state.written[0]).toMatchObject({
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    })
  })

  test("carries observe mode and search term recording through export then import", async () => {
    const source = singletonDatabase({
      id: "b0000000-0000-1000-8000-000000000005",
      tenantId,
      mode: "blocklist",
      blockedDomains: [],
      blockedCategories: [],
      allowedDomains: [],
      enabled: true,
      enforcement: "observe",
      recordSearchTerms: true,
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
      updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    })
    fakeDatabase = source.database
    const yaml = await assemblePack(tenantId, ["webSearch"], exportMeta)

    expect(yaml).toContain("enforcement: observe")
    expect(yaml).toContain("recordSearchTerms: true")

    const target = singletonDatabase(null)
    fakeDatabase = target.database
    await applyPack("c0000000-0000-1000-8000-000000000006", yaml, ["webSearch"], "overwrite")

    expect(target.state.written[0]).toMatchObject({ enforcement: "observe", recordSearchTerms: true })
  })

  test("carries a switched off local services setting through export then import", async () => {
    const source = singletonDatabase({
      id: "b0000000-0000-1000-8000-000000000007",
      tenantId,
      mode: "blocklist",
      blockedDomains: [],
      blockedCategories: [],
      allowedDomains: [],
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: false,
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
      updatedAt: new Date("2026-09-02T00:00:00.000Z"),
    })
    fakeDatabase = source.database
    const yaml = await assemblePack(tenantId, ["webSearch"], exportMeta)

    expect(yaml).toContain("allowLocalServices: false")

    const target = singletonDatabase(null)
    fakeDatabase = target.database
    await applyPack("c0000000-0000-1000-8000-000000000008", yaml, ["webSearch"], "overwrite")

    expect(target.state.written[0]).toMatchObject({ allowLocalServices: false })
  })

  test("imports a non-boolean local services setting as allowed", async () => {
    const yaml = `${packMeta}
webSearch:
  mode: blocklist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: []
  enabled: true
  allowLocalServices: "no"
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    await applyPack(tenantId, yaml, ["webSearch"], "overwrite")

    expect(target.state.written[0]).toMatchObject({ allowLocalServices: true })
  })

  test("imports an unknown enforcement value as enforce", async () => {
    const yaml = `${packMeta}
webSearch:
  mode: blocklist
  blockedDomains: []
  blockedCategories: []
  allowedDomains: []
  enabled: true
  enforcement: off
`
    const target = singletonDatabase(null)
    fakeDatabase = target.database
    await applyPack(tenantId, yaml, ["webSearch"], "overwrite")

    expect(target.state.written[0]).toMatchObject({ enforcement: "enforce", recordSearchTerms: false })
  })
})

describe("config pack parse refusals", () => {
  test.each([
    ["broken YAML", "version: [1", "config_pack_invalid_yaml"],
    ["a scalar document", "just text", "config_pack_invalid_yaml"],
    ["an unsupported version", "version: 7\nmeta:\n  name: x", "config_pack_version_unsupported"],
    ["a pack without meta", "version: 1", "config_pack_invalid_format"],
  ])("refuses %s with its own code and fixed text", (_label, yaml, code) => {
    expect(() => previewPack(yaml)).toThrow(expect.objectContaining({ code }))
    try {
      previewPack(yaml)
    } catch (error) {
      expect(error instanceof Error ? error.message : "").not.toContain("7")
    }
  })
})
