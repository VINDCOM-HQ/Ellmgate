import { beforeEach, describe, expect, mock, test } from "bun:test"
import { parse } from "yaml"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

type Row = Record<string, unknown>

const TENANT = "11110000-0000-4000-8000-000000000001"

const state: {
  memory: Row | null
  instructions: Row | null
  catalogue: Array<{ providerId: string; modelId: string }>
  transactionTenants: string[]
  failNextWrite: Error | null
} = { memory: null, instructions: null, catalogue: [], transactionTenants: [], failNextWrite: null }

const schema = await import("#schema")

function selectFrom(table: unknown): Row[] {
  if (table === schema.memoryConfigTable) return state.memory ? [state.memory] : []
  if (table === schema.managedConfigListTable) return state.instructions ? [state.instructions] : []
  if (table === schema.llmConfigTable) return state.catalogue.length > 0 ? [{ id: "model" }] : []
  return []
}

function tenantTx() {
  return {
    select: () => ({
      from: (table: unknown) => ({ where: () => ({ limit: async () => selectFrom(table) }) }),
    }),
    insert: (table: unknown) => ({
      values: (values: Row) => {
        if (table === schema.managedConfigListTable) {
          state.instructions = { id: "list-1", ...values }
          return Promise.resolve()
        }
        return {
          onConflictDoUpdate: async () => {
            if (state.failNextWrite) throw state.failNextWrite
            state.memory = { id: "memory-1", ...(state.memory ?? {}), ...values }
          },
        }
      },
    }),
    update: () => ({
      set: (values: Row) => ({
        where: async () => {
          state.instructions = { ...(state.instructions ?? {}), ...values }
        },
      }),
    }),
  }
}

function collectionTx() {
  return {
    delete: () => ({
      where: async () => {
        state.instructions = null
      },
    }),
    select: () => ({ from: () => ({ where: async () => (state.instructions ? [state.instructions] : []) }) }),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          state.instructions = { id: "list-2", ...values }
          return [state.instructions]
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  db: () => ({ transaction: async (run: (tx: unknown) => Promise<unknown>) => run(collectionTx()) }),
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    state.transactionTenants.push(tenantId)
    return run(tenantTx())
  },
}))

const { applyPack, applyPackWithAudit, assemblePack, previewPack } = await import("./config-pack")
const {
  EXISTING_SETTINGS_KEPT_NOTE,
  MEMORY_IMPORT_FAILED_MESSAGE,
  MODEL_UNAVAILABLE_NOTE,
  packMemoryWarnings,
  parsePackMemorySettings,
} = await import("./config-pack-memory")

const header = "version: 1\nmeta:\n  name: Pack\n"

const OLD_PACK = `${header}memoryConfig:
  autoCompaction: false
  outputPruning: true
  instructionFilePolicy: deny
  sessionMemoryEnabled: true
  sessionMemorySavePath: /tmp/memory
  maxSessionMemoryFiles: 12
  projectMemoryEnabled: false
  userMemoryEnabled: false
  customSystemPrompt: "  Always answer in Australian English.  "
  preCompactHook: "echo pre"
  sessionEndHook: "echo end"
  sessionStartHook: "echo start"
  personalisationEnabled: true
  maxMemoriesPerUser: 40
  memoryRetentionDays: 30
  autoExtractMemories: false
`

function storedRow(overrides: Row): Row {
  return {
    id: "memory-1",
    tenantId: TENANT,
    autoCompaction: true,
    outputPruning: true,
    compactionThresholdPercent: null,
    compactionModelProvider: null,
    compactionModelId: null,
    localSessionRetentionDays: null,
    gatewaySessionRetentionDays: null,
    personalisationEnabled: false,
    maxMemoriesPerUser: 100,
    memoryRetentionDays: null,
    autoExtractMemories: true,
    ...overrides,
  }
}

beforeEach(() => {
  state.memory = null
  state.instructions = null
  state.catalogue = []
  state.transactionTenants = []
  state.failNextWrite = null
})

describe("context and sessions config pack section", () => {
  test("imports an old pack with every retired key and ignores them", async () => {
    const result = await applyPack(TENANT, OLD_PACK, ["memoryConfig"], "overwrite")
    expect(result.memoryConfig).toEqual({ created: 1, updated: 0, skipped: 0, errors: [], notes: [] })
    expect(state.memory).toMatchObject({
      autoCompaction: false,
      outputPruning: true,
      compactionThresholdPercent: null,
      compactionModelProvider: null,
      compactionModelId: null,
      localSessionRetentionDays: null,
      gatewaySessionRetentionDays: null,
      personalisationEnabled: true,
      maxMemoriesPerUser: 40,
      memoryRetentionDays: 30,
      autoExtractMemories: false,
    })
    for (const key of MemoryConfig.RETIRED_KEYS) expect(state.memory).not.toHaveProperty(key)
    expect(state.transactionTenants).toEqual([TENANT])
  })

  test("never touches Instructions for a legacy custom system prompt", async () => {
    state.instructions = { id: "list-1", tenantId: TENANT, configKey: "instructions", entries: ["Be concise."] }
    await applyPack(TENANT, OLD_PACK, ["memoryConfig"], "overwrite")
    expect(state.instructions?.entries).toEqual(["Be concise."])
    state.instructions = null
    await applyPack(TENANT, OLD_PACK, ["memoryConfig"], "overwrite")
    expect(state.instructions).toBeNull()
  })

  test("skip keeps existing settings and reports them as skipped", async () => {
    state.memory = storedRow({ autoCompaction: true, gatewaySessionRetentionDays: 90 })
    const pack = `${header}memoryConfig:\n  autoCompaction: false\n  gatewaySessionRetentionDays: 7\n`
    const outcome = await applyPackWithAudit(TENANT, pack, ["memoryConfig"], "skip")
    expect(outcome.results.memoryConfig).toEqual({
      created: 0,
      updated: 0,
      skipped: 1,
      errors: [],
      notes: [EXISTING_SETTINGS_KEPT_NOTE],
    })
    expect(outcome.memoryAudit).toBeNull()
    expect(state.memory).toMatchObject({ autoCompaction: true, gatewaySessionRetentionDays: 90 })
  })

  test("skip still creates settings when the organisation has none", async () => {
    const pack = `${header}memoryConfig:\n  autoCompaction: false\n`
    const result = await applyPack(TENANT, pack, ["memoryConfig"], "skip")
    expect(result.memoryConfig?.created).toBe(1)
    expect(state.memory).toMatchObject({ autoCompaction: false })
  })

  test("overwrite returns a before and after audit of the change", async () => {
    state.memory = storedRow({ gatewaySessionRetentionDays: 90 })
    const pack = `${header}memoryConfig:\n  autoCompaction: false\n  gatewaySessionRetentionDays: 30\n`
    const outcome = await applyPackWithAudit(TENANT, pack, ["memoryConfig"], "overwrite")
    expect(outcome.results.memoryConfig?.updated).toBe(1)
    expect(outcome.memoryAudit).toEqual({
      section: "memory",
      before: { ...MemoryConfig.DEFAULTS, gatewaySessionRetentionDays: 90 },
      after: { ...MemoryConfig.DEFAULTS, autoCompaction: false, gatewaySessionRetentionDays: 30 },
      changed: ["autoCompaction", "gatewaySessionRetentionDays"],
    })
  })

  test("returns a generic error and hides the database message", async () => {
    state.failNextWrite = new Error('duplicate key value violates unique constraint "memory_config_tenant_id_key"')
    const outcome = await applyPackWithAudit(
      TENANT,
      `${header}memoryConfig:\n  autoCompaction: false\n`,
      ["memoryConfig"],
      "overwrite",
    )
    expect(outcome.results.memoryConfig?.errors).toEqual([MEMORY_IMPORT_FAILED_MESSAGE])
    expect(JSON.stringify(outcome.results)).not.toContain("constraint")
    expect(outcome.memoryAudit).toBeNull()
  })

  test("imports the new settings and keeps a compaction model that is enabled here", async () => {
    state.catalogue = [{ providerId: "anthropic", modelId: "claude-haiku-4-5" }]
    const pack = `${header}memoryConfig:
  compactionThresholdPercent: 70
  compactionModel:
    providerId: anthropic
    modelId: claude-haiku-4-5
  localSessionRetentionDays: 30
  gatewaySessionRetentionDays: 365
`
    const result = await applyPack(TENANT, pack, ["memoryConfig"], "skip")
    expect(result.memoryConfig?.notes).toEqual([])
    expect(state.memory).toMatchObject({
      compactionThresholdPercent: 70,
      compactionModelProvider: "anthropic",
      compactionModelId: "claude-haiku-4-5",
      localSessionRetentionDays: 30,
      gatewaySessionRetentionDays: 365,
    })
  })

  test("drops a compaction model that is not enabled here and says so", async () => {
    const pack = `${header}memoryConfig:\n  compactionModel:\n    providerId: other\n    modelId: missing\n`
    const result = await applyPack(TENANT, pack, ["memoryConfig"], "skip")
    expect(result.memoryConfig?.notes).toEqual([MODEL_UNAVAILABLE_NOTE])
    expect(state.memory).toMatchObject({ compactionModelProvider: null, compactionModelId: null })
  })

  test("exports the current settings without any retired key", async () => {
    state.memory = {
      id: "memory-1",
      tenantId: TENANT,
      autoCompaction: false,
      outputPruning: true,
      compactionThresholdPercent: 80,
      compactionModelProvider: "anthropic",
      compactionModelId: "claude-haiku-4-5",
      localSessionRetentionDays: null,
      gatewaySessionRetentionDays: 30,
      personalisationEnabled: false,
      maxMemoriesPerUser: 100,
      memoryRetentionDays: null,
      autoExtractMemories: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    const yaml = await assemblePack(TENANT, ["memoryConfig"], { name: "P", description: "", exportedBy: "a@b.test" })
    const exported = parse(yaml).memoryConfig as Record<string, unknown>
    expect(exported).toEqual({
      ...MemoryConfig.DEFAULTS,
      autoCompaction: false,
      compactionThresholdPercent: 80,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      gatewaySessionRetentionDays: 30,
    })
    for (const key of MemoryConfig.RETIRED_KEYS) expect(exported).not.toHaveProperty(key)
  })

  test("round trips an export through import", async () => {
    state.catalogue = [{ providerId: "anthropic", modelId: "claude-haiku-4-5" }]
    const settings: MemoryConfig.Settings = {
      ...MemoryConfig.DEFAULTS,
      compactionThresholdPercent: 60,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      localSessionRetentionDays: 14,
    }
    expect(parsePackMemorySettings(settings as unknown as Record<string, unknown>)).toEqual(settings)
  })

  test("treats out of range values as unset", () => {
    expect(
      parsePackMemorySettings({
        compactionThresholdPercent: 99,
        localSessionRetentionDays: 0,
        gatewaySessionRetentionDays: "30",
        compactionModel: { providerId: "a" },
      }),
    ).toEqual(MemoryConfig.DEFAULTS)
  })

  test("preview warns when a pack turns on or shortens web app conversation deletion", () => {
    const pack = `${header}memoryConfig:\n  gatewaySessionRetentionDays: 14\n`
    const turnOn = previewPack(pack, MemoryConfig.DEFAULTS).warnings
    expect(turnOn).toHaveLength(1)
    expect(turnOn[0]).toContain("conversations not used for 14 days will be deleted for everyone")
    expect(previewPack(pack, { ...MemoryConfig.DEFAULTS, gatewaySessionRetentionDays: 30 }).warnings).toHaveLength(1)
    expect(previewPack(pack, { ...MemoryConfig.DEFAULTS, gatewaySessionRetentionDays: 14 }).warnings).toEqual([])
    expect(previewPack(pack, { ...MemoryConfig.DEFAULTS, gatewaySessionRetentionDays: 7 }).warnings).toEqual([])
  })

  test("preview warns when an older pack would reset the new settings to blank", () => {
    const current: MemoryConfig.Settings = {
      ...MemoryConfig.DEFAULTS,
      compactionThresholdPercent: 70,
      localSessionRetentionDays: 30,
    }
    const warnings = packMemoryWarnings(parse(OLD_PACK).memoryConfig, current)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("compactionThresholdPercent, localSessionRetentionDays")
    expect(packMemoryWarnings(parse(OLD_PACK).memoryConfig, MemoryConfig.DEFAULTS)).toEqual([])
  })

  test("preview has no warnings for a pack without this section", () => {
    expect(previewPack(`${header}personas: []\n`).warnings).toEqual([])
  })
})
