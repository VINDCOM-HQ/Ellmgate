import { beforeEach, describe, expect, mock, test } from "bun:test"
import { parse } from "yaml"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"

mock.module("#db", () => ({
  db: () => {
    throw new Error("Database access was not expected")
  },
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

type Stored = { policy: MemoryPolicy.Settings; configured: boolean; invalid: boolean; updatedAt: string | null }

const TENANT = "11110000-0000-4000-8000-000000000001"
const UNCONFIGURED: Stored = { policy: MemoryPolicy.DEFAULTS, configured: false, invalid: false, updatedAt: null }
let stored: Stored = UNCONFIGURED
const replaced: Array<{ tenantId: string; policy: MemoryPolicy.Settings }> = []

mock.module("#lib/server/memory-policy-store.ts", () => ({
  loadMemoryPolicy: async () => stored,
  createMemoryPolicyIfAbsent: async () => {
    throw new Error("A skip import was not expected")
  },
  replaceMemoryPolicy: async (tenantId: string, policy: MemoryPolicy.Settings) => {
    replaced.push({ tenantId, policy })
    const created = !stored.configured
    const before = stored.policy
    stored = { policy, configured: true, invalid: false, updatedAt: null }
    return { before, after: stored, created }
  },
}))

const { applyPack, assemblePack, previewPack, SECTION_DESCRIPTORS, SECTION_KEYS } = await import("./config-pack")

const meta = { name: "Pack", description: "", exportedBy: "admin@example.test" }

const fullPolicy: MemoryPolicy.Settings = {
  enabled: true,
  retentionDays: 30,
  maxFactsPerWorkspace: 500,
  disallowedHalls: ["personal", "customers"],
  digestTokens: 300,
}

beforeEach(() => {
  stored = UNCONFIGURED
  replaced.length = 0
})

describe("workspace memory policy config pack section", () => {
  test("is a supported, described settings section", () => {
    expect(SECTION_KEYS).toContain("memoryPolicy")
    expect(SECTION_DESCRIPTORS.find((section) => section.key === "memoryPolicy")).toEqual({
      key: "memoryPolicy",
      label: "Workspace memory",
      group: "settings",
      description: "Agent workspace memory on or off, retention, limits and blocked categories",
    })
  })

  test("is left out of the export when no policy has been saved", async () => {
    const yaml = await assemblePack(TENANT, ["memoryPolicy"], meta)
    expect(parse(yaml).memoryPolicy).toBeUndefined()
  })

  test("is left out of the export when the stored policy is invalid", async () => {
    stored = { policy: MemoryPolicy.DEFAULTS, configured: true, invalid: true, updatedAt: null }
    const yaml = await assemblePack(TENANT, ["memoryPolicy"], meta)
    expect(parse(yaml).memoryPolicy).toBeUndefined()
  })

  test("round trips a saved policy through export then import into another tenant", async () => {
    stored = { policy: fullPolicy, configured: true, invalid: false, updatedAt: "2026-10-19T00:00:00.000Z" }
    const yaml = await assemblePack(TENANT, ["memoryPolicy"], meta)
    expect(parse(yaml).memoryPolicy).toEqual(fullPolicy)
    expect(previewPack(yaml).sections.memoryPolicy).toEqual({ count: 1, valid: true, errors: [] })

    stored = UNCONFIGURED
    const target = "22220000-0000-4000-8000-000000000002"
    const result = await applyPack(target, yaml, ["memoryPolicy"], "overwrite")
    expect(result.memoryPolicy).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] })
    expect(replaced).toEqual([{ tenantId: target, policy: fullPolicy }])
  })

  test("reports an update when an overwrite import replaces the existing policy", async () => {
    stored = { policy: MemoryPolicy.DEFAULTS, configured: true, invalid: false, updatedAt: null }
    const yaml = [
      "version: 1",
      "meta:",
      "  name: P",
      "memoryPolicy:",
      "  enabled: false",
      "  retentionDays: 0",
      "  maxFactsPerWorkspace: 0",
      "  disallowedHalls: []",
      "  digestTokens: 200",
      "",
    ].join("\n")
    const result = await applyPack(TENANT, yaml, ["memoryPolicy"], "overwrite")
    expect(result.memoryPolicy).toEqual({ created: 0, updated: 1, skipped: 0, errors: [] })
  })

  test.each([
    ["a list instead of an object", "memoryPolicy:\n  - true\n", "Expected an object"],
    ["a partial section", "memoryPolicy:\n  enabled: true\n", "Invalid workspace memory policy"],
    [
      "a retention above ten years",
      "memoryPolicy:\n  enabled: true\n  retentionDays: 3651\n  maxFactsPerWorkspace: 0\n  disallowedHalls: []\n  digestTokens: 200\n",
      "Invalid workspace memory policy",
    ],
    [
      "a hall with a path",
      "memoryPolicy:\n  enabled: true\n  retentionDays: 0\n  maxFactsPerWorkspace: 0\n  disallowedHalls: ['../etc']\n  digestTokens: 200\n",
      "Invalid workspace memory policy: disallowedHalls.0",
    ],
    [
      "an unknown key",
      "memoryPolicy:\n  enabled: true\n  retentionDays: 0\n  maxFactsPerWorkspace: 0\n  disallowedHalls: []\n  digestTokens: 200\n  tenantId: x\n",
      "Invalid workspace memory policy",
    ],
  ])("rejects %s without writing", async (_label, section, message) => {
    const yaml = `version: 1\nmeta:\n  name: Bad\n${section}`
    const result = await applyPack(TENANT, yaml, ["memoryPolicy"], "overwrite")
    expect(result.memoryPolicy?.created).toBe(0)
    expect(result.memoryPolicy?.updated).toBe(0)
    expect(result.memoryPolicy?.errors[0]).toStartWith(message)
    expect(result.memoryPolicy?.errors[0]).not.toMatch(/[{}[\]"]/)
    expect(replaced).toEqual([])
  })

  test("lives in its own module like the memory config section", async () => {
    const section = await import("./config-pack-memory-policy")
    expect(typeof section.exportPackMemoryPolicy).toBe("function")
    expect(typeof section.applyPackMemoryPolicy).toBe("function")
  })
})
