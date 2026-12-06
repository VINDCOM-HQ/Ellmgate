import { beforeEach, describe, expect, it, mock } from "bun:test"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

const TENANT = "11110000-0000-4000-8000-000000000001"

let stored: Record<string, unknown> | undefined
let failing = false
const written: Record<string, unknown>[] = []
const logs: Array<{ level: string; message: string; context: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string, context?: unknown) => logs.push({ level: "warn", message, context }),
    error: (message: string, context?: unknown) => logs.push({ level: "error", message, context }),
    info: () => undefined,
    debug: () => undefined,
  },
}))

mock.module("#db", () => ({
  withTenantDbTransaction: async (_tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    if (failing) throw new Error("connection to 10.0.0.5 refused for role app_user")
    return run({
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (stored ? [stored] : []) }) }),
      }),
      insert: () => ({
        values: (values: Record<string, unknown>) => ({
          onConflictDoUpdate: async () => {
            written.push(values)
            stored = { ...values, updatedAt: new Date("2026-10-20T00:00:00.000Z") }
          },
        }),
      }),
    })
  },
}))

const { loadAgentMemoryPolicy, loadMemoryPolicy, replaceMemoryPolicy, rowToStoredMemoryPolicy, saveMemoryPolicy } =
  await import("./memory-policy-store")

const CORRUPT = {
  enabled: true,
  retentionDays: -5,
  maxFactsPerWorkspace: 0,
  disallowedHalls: "personal",
  digestTokens: 200,
  updatedAt: null,
}

const FULL: MemoryPolicy.Settings = {
  enabled: true,
  retentionDays: 30,
  maxFactsPerWorkspace: 100,
  disallowedHalls: ["personal"],
  digestTokens: 250,
}

beforeEach(() => {
  stored = undefined
  failing = false
  written.length = 0
  logs.length = 0
})

describe("loadAgentMemoryPolicy", () => {
  it("sends memory off when the tenant has not configured it", async () => {
    expect(await loadAgentMemoryPolicy(TENANT)).toEqual(MemoryPolicy.toManaged(MemoryPolicy.DEFAULTS))
  })

  it("sends the stored policy", async () => {
    stored = { ...FULL, updatedAt: new Date() }
    expect(await loadAgentMemoryPolicy(TENANT)).toEqual(FULL)
  })

  it("sends memory off explicitly when the policy cannot be read and logs the tenant only", async () => {
    failing = true
    expect(await loadAgentMemoryPolicy(TENANT)).toEqual({
      ...MemoryPolicy.toManaged(MemoryPolicy.DEFAULTS),
      enabled: false,
    })
    expect(logs).toHaveLength(1)
    expect(logs[0]?.context).toEqual({ tenantId: TENANT })
    expect(JSON.stringify(logs[0])).not.toContain("10.0.0.5")
    expect(JSON.stringify(logs[0])).not.toContain("app_user")
  })
})

describe("a stored row that breaks the schema", () => {
  it("reads as memory off, marked invalid, with a warning", () => {
    const view = rowToStoredMemoryPolicy(CORRUPT, TENANT)
    expect(view.policy).toEqual(MemoryPolicy.DEFAULTS)
    expect(view.configured).toBe(true)
    expect(view.invalid).toBe(true)
    expect(logs).toEqual([
      {
        level: "warn",
        message: "stored workspace memory policy is invalid; treating it as off",
        context: { tenantId: TENANT },
      },
    ])
  })

  it("is reported invalid by loadMemoryPolicy", async () => {
    stored = CORRUPT
    expect((await loadMemoryPolicy(TENANT)).invalid).toBe(true)
  })

  it("refuses a partial save so defaults never silently replace it", async () => {
    stored = CORRUPT
    await expect(saveMemoryPolicy(TENANT, { enabled: true })).rejects.toMatchObject({ status: 409 })
    expect(written).toEqual([])
  })

  it("accepts a save that sends every setting", async () => {
    stored = CORRUPT
    const change = await saveMemoryPolicy(TENANT, FULL)
    expect(change.after.policy).toEqual(FULL)
    expect(change.after.invalid).toBe(false)
  })
})

describe("replaceMemoryPolicy", () => {
  it("writes the full settings", async () => {
    const change = await replaceMemoryPolicy(TENANT, FULL)
    expect(change.created).toBe(true)
    expect(written[0]).toMatchObject(FULL)
  })
})
