import { beforeEach, describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const licence = { licensed: true, tier: "community" }
const row = (prefix: string, n: number, extra: Record<string, unknown> = {}, tenantId = HOME_TENANT_ID) => ({
  id: `${prefix}000000-0000-4000-8000-00000000000${n}`,
  tenantId,
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
  ...extra,
})
const tables: Record<string, Record<string, unknown>[]> = { policy: [], agent_persona: [] }
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const { applyCollectionRows } = await import("./config-pack-apply")
const { personaPackAdapter, policyPackAdapter } = await import("./config-pack-tables")

const packPolicy = (n: number) => ({ name: `Pack ${n}`, type: "tool", rules: [], priority: n })
const packPersona = (name: string) => ({ name, prompt: "Help." })
const inserted = (table: string) => fake.writes.filter((write) => write.op === "insert" && write.table === table)
const deleted = (table: string) => fake.writes.filter((write) => write.op === "delete" && write.table === table)

beforeEach(() => {
  fake.writes.length = 0
  licence.licensed = true
  licence.tier = "community"
  tables.policy = [1, 2, 3].map((n) => row("33", n, { name: `Existing ${n}` }))
  tables.agent_persona = [row("22", 1, { name: "build" }), row("22", 2, { name: "alpha" })]
})

describe("config pack import keeps the Community limits", () => {
  it("imports policies up to the limit", async () => {
    const result = await applyCollectionRows(HOME_TENANT_ID, [packPolicy(1), packPolicy(2)], policyPackAdapter, "skip")
    expect(result).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] })
  })

  it("refuses the whole section when it would pass the limit, and writes nothing", async () => {
    const result = await applyCollectionRows(
      HOME_TENANT_ID,
      [packPolicy(1), packPolicy(2), packPolicy(3)],
      policyPackAdapter,
      "skip",
    )
    expect(result.created).toBe(0)
    expect(result.errors).toEqual([
      "This pack would go past the Community Edition limit of 5 policies, so this section was not imported. Activate Enterprise to import it.",
    ])
    expect(inserted("policy")).toEqual([])
  })

  it("does not count items the pack skips because they already exist", async () => {
    const result = await applyCollectionRows(
      HOME_TENANT_ID,
      [
        { ...packPolicy(1), name: "Existing 1" },
        { ...packPolicy(2), name: "Existing 2" },
        packPolicy(3),
        packPolicy(4),
      ],
      policyPackAdapter,
      "skip",
    )
    expect(result).toEqual({ created: 2, updated: 0, skipped: 2, errors: [] })
  })

  it("counts only the pack when replacing everything, and keeps the stored rows when refused", async () => {
    const six = [1, 2, 3, 4, 5, 6].map(packPolicy)
    const refused = await applyCollectionRows(HOME_TENANT_ID, six, policyPackAdapter, "overwrite")
    expect(refused.errors).toHaveLength(1)
    expect(deleted("policy")).toEqual([])
    const replaced = await applyCollectionRows(HOME_TENANT_ID, six.slice(0, 5), policyPackAdapter, "overwrite")
    expect(replaced.created).toBe(5)
    expect(deleted("policy")).toHaveLength(1)
  })

  it("lets built-in personas through, refuses built-in names without a row and stops custom ones past the limit", async () => {
    const provided = await applyCollectionRows(
      HOME_TENANT_ID,
      [packPersona("plan"), packPersona("orchestrator"), packPersona("beta")],
      personaPackAdapter,
      "skip",
    )
    expect(provided).toEqual({
      created: 2,
      updated: 0,
      skipped: 0,
      errors: ["orchestrator: this name belongs to a built-in agent"],
    })
    tables.agent_persona = [...tables.agent_persona, row("22", 3, { name: "beta" })]
    const custom = await applyCollectionRows(HOME_TENANT_ID, [packPersona("gamma")], personaPackAdapter, "skip")
    expect(custom.errors[0]).toContain("2 custom personas")
  })

  it("ignores another tenant's rows when counting", async () => {
    tables.policy = [
      ...tables.policy,
      ...[4, 5, 6].map((n) => row("39", n, { name: `Foreign ${n}` }, FOREIGN_TENANT_ID)),
    ]
    const result = await applyCollectionRows(HOME_TENANT_ID, [packPolicy(1), packPolicy(2)], policyPackAdapter, "skip")
    expect(result.created).toBe(2)
  })

  it("imports any number in Enterprise", async () => {
    licence.tier = "enterprise"
    const result = await applyCollectionRows(
      HOME_TENANT_ID,
      [1, 2, 3, 4, 5, 6, 7].map(packPolicy),
      policyPackAdapter,
      "overwrite",
    )
    expect(result.created).toBe(7)
  })
})
