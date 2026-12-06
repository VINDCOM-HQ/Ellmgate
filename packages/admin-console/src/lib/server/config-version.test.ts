import { describe, expect, mock, test } from "bun:test"

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

const FIXED = new Date("2025-01-01T00:00:00.000Z")
let memoryPolicyUpdatedAt = FIXED
let skillUpdatedAt = FIXED
const tenantScopedTables: unknown[] = []

mock.module("#db", () => {
  const schema = require("#schema") as { memoryPolicyTable: unknown; managedSkillTable: unknown }
  function builder(tenantScoped: boolean) {
    let rows: { updatedAt: Date }[] = []
    const query: Record<string, unknown> = {
      select: () => query,
      from: (table: unknown) => {
        if (tenantScoped) tenantScopedTables.push(table)
        rows = [
          {
            updatedAt:
              table === schema.memoryPolicyTable && tenantScoped
                ? memoryPolicyUpdatedAt
                : table === schema.managedSkillTable
                  ? skillUpdatedAt
                  : FIXED,
          },
        ]
        return query
      },
      where: () => query,
      limit: () => query,
      then: (resolve: (value: { updatedAt: Date }[]) => unknown) => resolve(rows),
      catch: () => query,
    }
    return query
  }
  return {
    db: () => builder(false),
    withTenantDbTransaction: async (_tenantId: string, run: (tx: unknown) => Promise<unknown>) => run(builder(true)),
  }
})

const { computeConfigVersion } = await import("./config-version")
const { memoryPolicyTable } = await import("#schema")

describe("computeConfigVersion", () => {
  test("changes when the workspace memory policy is saved, read inside the tenant transaction", async () => {
    memoryPolicyUpdatedAt = new Date("2025-06-01T00:00:00.000Z")
    const before = await computeConfigVersion("tenant-1")
    memoryPolicyUpdatedAt = new Date("2025-06-02T00:00:00.000Z")
    const after = await computeConfigVersion("tenant-1")
    expect(after).not.toBe(before)
    expect(tenantScopedTables).toContain(memoryPolicyTable)
  })

  test("changes when a skill is renamed to fix a withheld name", async () => {
    skillUpdatedAt = FIXED
    const before = await computeConfigVersion("tenant-1")
    skillUpdatedAt = new Date("2025-07-01T00:00:00.000Z")
    const after = await computeConfigVersion("tenant-1")
    expect(after).not.toBe(before)
  })
})
