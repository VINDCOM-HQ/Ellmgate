import { beforeEach, describe, expect, mock, test } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import type { SecurityPoliciesConsoleModule } from "@vindcom/platform-core/enterprise-contracts/security-policies"

type Row = Record<string, unknown>

let fakeDatabase: unknown = null

mock.module("#db", () => ({
  db: () => {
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

const passThroughPolicies: Pick<SecurityPoliciesConsoleModule, "applyConfigPackSection"> = {
  applyConfigPackSection: async (input, host) => host.applySecurityRow(input.tenantId, input.data),
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadOptionalSecurityPolicies: async () => passThroughPolicies,
}))

type StoredMemory = { policy: MemoryPolicy.Settings; configured: boolean; invalid: boolean; updatedAt: string | null }
type StoredLanguage = { policy: LanguagePolicy.Managed; configured: boolean; updatedAt: string | null }

let storedMemory: StoredMemory = { policy: MemoryPolicy.DEFAULTS, configured: false, invalid: false, updatedAt: null }
let storedLanguage: StoredLanguage = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
const memoryWrites: MemoryPolicy.Settings[] = []
const languageWrites: LanguagePolicy.Managed[] = []
const storeCalls: string[] = []

mock.module("#lib/server/memory-policy-store.ts", () => ({
  loadMemoryPolicy: async () => {
    storeCalls.push("loadMemoryPolicy")
    return storedMemory
  },
  createMemoryPolicyIfAbsent: async (_tenantId: string, policy: MemoryPolicy.Settings) => {
    storeCalls.push("createMemoryPolicyIfAbsent")
    if (storedMemory.configured) return false
    memoryWrites.push(policy)
    storedMemory = { policy, configured: true, invalid: false, updatedAt: null }
    return true
  },
  replaceMemoryPolicy: async (_tenantId: string, policy: MemoryPolicy.Settings) => {
    storeCalls.push("replaceMemoryPolicy")
    memoryWrites.push(policy)
    const created = !storedMemory.configured
    const before = storedMemory.policy
    storedMemory = { policy, configured: true, invalid: false, updatedAt: null }
    return { before, after: storedMemory, created }
  },
}))

mock.module("#lib/server/language-policy.ts", () => ({
  loadLanguagePolicy: async () => {
    storeCalls.push("loadLanguagePolicy")
    return storedLanguage
  },
  createLanguagePolicyIfAbsent: async (_tenantId: string, policy: LanguagePolicy.Managed) => {
    storeCalls.push("createLanguagePolicyIfAbsent")
    if (storedLanguage.configured) return false
    languageWrites.push(policy)
    storedLanguage = { policy, configured: true, updatedAt: null }
    return true
  },
  replaceLanguagePolicy: async (_tenantId: string, policy: LanguagePolicy.Managed) => {
    storeCalls.push("replaceLanguagePolicy")
    languageWrites.push(policy)
    const created = !storedLanguage.configured
    const before = storedLanguage.policy
    storedLanguage = { policy, configured: true, updatedAt: null }
    return { before, after: storedLanguage, created }
  },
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
            state.written.push(values)
            state.stored = { ...state.stored, ...values }
            return [state.stored]
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          state.written.push(values)
          state.stored = values
          return [values]
        },
      }),
    }),
  }
  return { state, database: { select, transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx) } }
}

const { applyPack, EXISTING_SETTINGS_KEPT } = await import("./config-pack")

const TARGET = "c0000000-0000-1000-8000-000000000002"
const EXISTING = { id: "b0000000-0000-1000-8000-000000000001", tenantId: TARGET, enabled: false }

const packMeta = `
version: 1
meta:
  name: Hand written pack
  description: ""
  exportedAt: 2026-10-01T00:00:00.000Z
  exportedBy: admin@example.com
`

const SECTION_YAML = {
  securityConfig: `securityConfig:\n  enabled: true\n`,
  webSearch: `webSearch:\n  mode: blocklist\n  blockedDomains: [example.com]\n  blockedCategories: []\n  allowedDomains: []\n  enabled: true\n`,
  advisorConfig: `advisorConfig:\n  enabled: true\n  sensitivity: strict\n`,
} as const

const KEPT = { created: 0, updated: 0, skipped: 1, errors: [], notes: [EXISTING_SETTINGS_KEPT] }

const memoryYaml = `${packMeta}
memoryPolicy:
  enabled: true
  retentionDays: 30
  maxFactsPerWorkspace: 500
  disallowedHalls: [personal]
  digestTokens: 300
`

const languageYaml = `${packMeta}
languagePolicy:
  enabled: true
  language: en-AU
  spelling: au
  formality: formal
  forbiddenCharacters: []
  forbiddenPhrases: []
  styleGuide: Short sentences.
`

beforeEach(() => {
  fakeDatabase = null
  storedMemory = { policy: MemoryPolicy.DEFAULTS, configured: false, invalid: false, updatedAt: null }
  storedLanguage = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
  memoryWrites.length = 0
  languageWrites.length = 0
  storeCalls.length = 0
  licenseFeatures = License.DEFAULT_FEATURES.enterprise
})

describe("a skip import leaves existing settings sections untouched", () => {
  test.each(Object.keys(SECTION_YAML) as (keyof typeof SECTION_YAML)[])(
    "%s keeps the organisation's existing settings and writes nothing",
    async (section) => {
      const target = singletonDatabase({ ...EXISTING })
      fakeDatabase = target.database
      const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "skip")
      expect(results[section]).toEqual(KEPT)
      expect(target.state.written).toEqual([])
      expect(target.state.stored).toEqual(EXISTING)
    },
  )

  test.each(Object.keys(SECTION_YAML) as (keyof typeof SECTION_YAML)[])(
    "%s is created by a skip import when the organisation has none yet",
    async (section) => {
      const target = singletonDatabase(null)
      fakeDatabase = target.database
      const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "skip")
      expect(results[section]).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
      expect(target.state.written).toHaveLength(1)
    },
  )

  test.each(Object.keys(SECTION_YAML) as (keyof typeof SECTION_YAML)[])(
    "%s is replaced only by an explicit overwrite import",
    async (section) => {
      const target = singletonDatabase({ ...EXISTING })
      fakeDatabase = target.database
      const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "overwrite")
      expect(results[section]).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
      expect(target.state.written).toHaveLength(1)
    },
  )

  test("the workspace memory policy is kept by skip and replaced by overwrite", async () => {
    storedMemory = { ...storedMemory, configured: true }
    const skipped = await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "skip")
    expect(skipped.memoryPolicy).toEqual(KEPT)
    expect(memoryWrites).toEqual([])
    const replaced = await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "overwrite")
    expect(replaced.memoryPolicy).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
    expect(memoryWrites).toHaveLength(1)
  })

  test("a skip import creates the workspace memory policy when none is saved", async () => {
    const results = await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "skip")
    expect(results.memoryPolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(memoryWrites).toHaveLength(1)
  })

  test("the language policy is kept by skip and replaced by overwrite", async () => {
    storedLanguage = { ...storedLanguage, configured: true }
    const skipped = await applyPack(TARGET, languageYaml, ["languagePolicy"], "skip")
    expect(skipped.languagePolicy).toEqual(KEPT)
    expect(languageWrites).toEqual([])
    const replaced = await applyPack(TARGET, languageYaml, ["languagePolicy"], "overwrite")
    expect(replaced.languagePolicy).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
    expect(languageWrites).toHaveLength(1)
  })

  test("a skip import creates the language policy when none is saved", async () => {
    const results = await applyPack(TARGET, languageYaml, ["languagePolicy"], "skip")
    expect(results.languagePolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(languageWrites).toHaveLength(1)
  })
})

describe("a skip import decides keep or create in one step", () => {
  test("the memory policy skip decision and write are one atomic store call", async () => {
    storedMemory = { ...storedMemory, configured: true }
    const kept = await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "skip")
    expect(kept.memoryPolicy).toEqual(KEPT)
    expect(storeCalls).toEqual(["createMemoryPolicyIfAbsent"])
  })

  test("a skip import that finds no memory policy creates it through the same atomic call", async () => {
    const created = await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "skip")
    expect(created.memoryPolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(storeCalls).toEqual(["createMemoryPolicyIfAbsent"])
    expect(memoryWrites).toHaveLength(1)
  })

  test("the language policy skip decision and write are one atomic store call", async () => {
    storedLanguage = { ...storedLanguage, configured: true }
    const kept = await applyPack(TARGET, languageYaml, ["languagePolicy"], "skip")
    expect(kept.languagePolicy).toEqual(KEPT)
    expect(storeCalls).toEqual(["createLanguagePolicyIfAbsent"])
  })

  test("a skip import that finds no language policy creates it through the same atomic call", async () => {
    const created = await applyPack(TARGET, languageYaml, ["languagePolicy"], "skip")
    expect(created.languagePolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(storeCalls).toEqual(["createLanguagePolicyIfAbsent"])
    expect(languageWrites).toHaveLength(1)
  })

  test("an overwrite import replaces the policies without the keep-or-create call", async () => {
    await applyPack(TARGET, memoryYaml, ["memoryPolicy"], "overwrite")
    await applyPack(TARGET, languageYaml, ["languagePolicy"], "overwrite")
    expect(storeCalls).toEqual(["replaceMemoryPolicy", "replaceLanguagePolicy"])
  })
})

describe("kept settings never report a licence refusal", () => {
  const LICENSED_SECTIONS = ["securityConfig", "advisorConfig"] as const

  test.each(LICENSED_SECTIONS)(
    "%s kept by a Community skip import reports the settings kept, not the licence",
    async (section) => {
      licenseFeatures = License.DEFAULT_FEATURES.community
      const target = singletonDatabase({ ...EXISTING })
      fakeDatabase = target.database
      const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "skip")
      expect(results[section]).toEqual(KEPT)
      expect(target.state.written).toEqual([])
    },
  )

  test.each(LICENSED_SECTIONS)(
    "%s still reports the licence when a Community skip import would write",
    async (section) => {
      licenseFeatures = License.DEFAULT_FEATURES.community
      const target = singletonDatabase(null)
      fakeDatabase = target.database
      const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "skip")
      expect(results[section]).toMatchObject({ created: 0, updated: 0, skipped: 1, errors: [] })
      expect(results[section]?.notes?.[0]).toContain("Enterprise license")
      expect(target.state.written).toEqual([])
    },
  )

  test.each(LICENSED_SECTIONS)("%s overwrite without the licence still reports the licence", async (section) => {
    licenseFeatures = License.DEFAULT_FEATURES.community
    const target = singletonDatabase({ ...EXISTING })
    fakeDatabase = target.database
    const results = await applyPack(TARGET, `${packMeta}${SECTION_YAML[section]}`, [section], "overwrite")
    expect(results[section]?.notes?.[0]).toContain("Enterprise license")
    expect(target.state.written).toEqual([])
  })
})
