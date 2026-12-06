import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName } from "drizzle-orm"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const EDITOR = "c0000000-0000-4000-8000-000000000003"
const SAVED_AT = new Date("2026-12-05T00:00:00.000Z")

type Row = {
  id: string
  tenantId: string
  level: string
  components: Record<string, unknown>
  debugUntil: Date | null
  updatedBy: string | null
  createdAt: Date
  updatedAt: Date
}

const store: { row: Row | undefined; operations: string[]; warnings: string[] } = {
  row: undefined,
  operations: [],
  warnings: [],
}

function tableOf(table: unknown): string {
  return getTableName(table as never)
}

function rowFrom(tenantId: string, values: Record<string, unknown>): Row {
  return {
    id: "d0000000-0000-4000-8000-000000000004",
    tenantId,
    level: String(values.level),
    components: (values.components as Record<string, unknown>) ?? {},
    debugUntil: (values.debugUntil as Date | null | undefined) ?? null,
    updatedBy: (values.updatedBy as string | null) ?? null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
  }
}

function executor() {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            store.operations.push(`select:${tableOf(table)}`)
            return store.row ? [{ ...store.row }] : []
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          store.operations.push(`upsert:${tableOf(table)}`)
          store.row = rowFrom(String(values.tenantId), values)
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        store.operations.push(`delete:${tableOf(table)}`)
        store.row = undefined
      },
    }),
    update: (table: unknown) => ({
      set: () => ({
        where: async () => {
          store.operations.push(`update:${tableOf(table)}`)
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  withTenantDbTransaction: async (_tenantId: string, run: (tx: object) => Promise<unknown>) => run(executor()),
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string) => store.warnings.push(message),
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  },
}))

const settings = await import("./logging-settings")

describe("logging settings store", () => {
  beforeEach(() => {
    store.row = undefined
    store.operations = []
    store.warnings = []
  })

  test("reports no setting and delivers no logging block while nothing is configured", async () => {
    expect(await settings.loadLoggingSettings(TENANT)).toEqual({
      level: null,
      components: {},
      debugUntil: null,
      updatedAt: null,
    })
    expect(await settings.loadAgentLogging(TENANT)).toBeUndefined()
    expect(await settings.loadGatewayLogging(TENANT)).toBeUndefined()
    expect(await settings.loadWebuiLogging(TENANT)).toBeUndefined()
  })

  test("saves the setting, bumps the tenant config version and returns the before and after views", async () => {
    const saved = await settings.saveLoggingSettings(
      TENANT,
      { level: "warn", components: { webui: "error", engine: "debug" } },
      EDITOR,
    )
    expect(saved.before).toEqual({ level: null, components: {}, debugUntil: null, updatedAt: null })
    expect(saved.after).toEqual({
      level: "warn",
      components: { engine: "debug", webui: "error" },
      debugUntil: null,
      updatedAt: SAVED_AT.toISOString(),
    })
    expect(store.operations).toEqual([
      "select:logging_settings",
      "upsert:logging_settings",
      "update:tenant",
      "select:logging_settings",
    ])
    expect(store.row?.updatedBy).toBe(EDITOR)
  })

  test("resolves each recipient's block from the stored setting", async () => {
    await settings.saveLoggingSettings(
      TENANT,
      { level: "info", components: { tui: "debug", gateway: "warn", webui: "error" } },
      EDITOR,
    )
    expect(await settings.loadAgentLogging(TENANT)).toEqual({ level: "info", components: { tui: "debug" } })
    expect(await settings.loadGatewayLogging(TENANT)).toEqual({ level: "warn" })
    expect(await settings.loadWebuiLogging(TENANT)).toEqual({ level: "error" })
  })

  test("stores debugUntil and delivers it only to recipients whose level is debug", async () => {
    const until = "2026-12-06T00:00:00.000Z"
    const saved = await settings.saveLoggingSettings(
      TENANT,
      { level: "info", components: { engine: "debug", gateway: "warn" }, debugUntil: until },
      EDITOR,
    )
    expect(store.row?.debugUntil?.toISOString()).toBe(until)
    expect(saved.after.debugUntil).toBe(until)
    expect(await settings.loadAgentLogging(TENANT)).toEqual({
      level: "info",
      components: { engine: "debug" },
      debugUntil: until,
    })
    expect(await settings.loadGatewayLogging(TENANT)).toEqual({ level: "warn" })
    const withoutEnd = await settings.saveLoggingSettings(TENANT, { level: "debug" }, EDITOR)
    expect(store.row?.debugUntil).toBeNull()
    expect(withoutEnd.after.debugUntil).toBeNull()
  })

  test("clearing deletes the row and still bumps the tenant config version", async () => {
    await settings.saveLoggingSettings(TENANT, { level: "debug" }, EDITOR)
    store.operations = []
    const cleared = await settings.saveLoggingSettings(TENANT, { level: null }, EDITOR)
    expect(cleared.before.level).toBe("debug")
    expect(cleared.after).toEqual({ level: null, components: {}, debugUntil: null, updatedAt: null })
    expect(store.operations).toEqual(["select:logging_settings", "delete:logging_settings", "update:tenant"])
    expect(await settings.loadAgentLogging(TENANT)).toBeUndefined()
  })

  test("delivers nothing and warns when the stored row is not valid", async () => {
    store.row = rowFrom(TENANT, { level: "trace", components: {} })
    expect(await settings.loadAgentLogging(TENANT)).toBeUndefined()
    expect(store.warnings).toHaveLength(1)
    expect(await settings.loadLoggingSettings(TENANT)).toEqual({
      level: null,
      components: {},
      debugUntil: null,
      updatedAt: null,
    })
  })
})

afterAll(() => {
  mock.restore()
})
