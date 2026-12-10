import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { getTableName } from "drizzle-orm"
import * as actualDb from "#db"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const EDITOR = "c0000000-0000-4000-8000-000000000003"
const ROW_ID = "d0000000-0000-4000-8000-000000000004"
const CREATED_AT = new Date("2026-12-05T00:00:00.000Z")
const SAVED_AT = new Date("2026-12-07T00:00:00.000Z")

type Row = {
  id: string
  tenantId: string
  pagePreviewsToModel: boolean
  updatedBy: string | null
  createdAt: Date
  updatedAt: Date
}

const store: { row: Row | undefined; operations: string[]; missingTable: boolean } = {
  row: undefined,
  operations: [],
  missingTable: false,
}

function tableOf(table: unknown): string {
  return getTableName(table as never)
}

function selected(table: unknown, mode: string): Row[] {
  store.operations.push(`${mode}:${tableOf(table)}`)
  return store.row ? [{ ...store.row }] : []
}

function executor() {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => selected(table, "select"),
          for: async () => selected(table, "lock"),
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            store.operations.push(`insert:${tableOf(table)}`)
            if (store.row) return []
            store.row = {
              id: ROW_ID,
              tenantId: String(values.tenantId),
              pagePreviewsToModel: true,
              updatedBy: (values.updatedBy as string | null) ?? null,
              createdAt: CREATED_AT,
              updatedAt: CREATED_AT,
            }
            return [{ id: ROW_ID }]
          },
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          store.operations.push(`update:${tableOf(table)}`)
          if (tableOf(table) === "document_settings" && store.row) {
            store.row = {
              ...store.row,
              pagePreviewsToModel: Boolean(values.pagePreviewsToModel),
              updatedBy: (values.updatedBy as string | null) ?? null,
              updatedAt: SAVED_AT,
            }
          }
          const rows = store.row ? [{ ...store.row }] : []
          return Object.assign(Promise.resolve(undefined), { returning: async () => rows })
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (_tenantId: string, run: (tx: object) => Promise<unknown>) => {
    if (store.missingTable) throw Object.assign(new Error("relation does not exist"), { code: "42P01" })
    return run(executor())
  },
}))

const settings = await import("./document-settings-store")
const { computeETag } = await import("#lib/server/api-utils.ts")

const ON_TAG = await computeETag({ pagePreviewsToModel: true })
const OFF_TAG = await computeETag({ pagePreviewsToModel: false })

function tags(...values: string[]) {
  return { kind: "tags" as const, tags: values.map((opaque) => ({ weak: false, opaque })) }
}

describe("document settings store", () => {
  beforeEach(() => {
    store.row = undefined
    store.operations = []
    store.missingTable = false
  })

  test("reads previews as on with no saved time while nothing is configured", async () => {
    const read = await settings.readDocumentSettings(TENANT)
    expect(read.view).toEqual({ pagePreviewsToModel: true, updatedAt: null })
    expect(read.etag).toBe(ON_TAG)
    expect(await settings.loadPagePreviewsSwitch(TENANT)).toBe(true)
  })

  test("turns previews off from the unconfigured version, records the editor and bumps the tenant", async () => {
    const saved = await settings.saveDocumentSettings(TENANT, tags(ON_TAG), { pagePreviewsToModel: false }, EDITOR)
    expect(saved.before).toEqual({ pagePreviewsToModel: true, updatedAt: null })
    expect(saved.view).toEqual({ pagePreviewsToModel: false, updatedAt: SAVED_AT.toISOString() })
    expect(saved.etag).toBe(OFF_TAG)
    expect(saved.rowId).toBe(ROW_ID)
    expect(store.row?.updatedBy).toBe(EDITOR)
    expect(store.operations).toEqual([
      "insert:document_settings",
      "lock:document_settings",
      "update:document_settings",
      "update:tenant",
    ])
    expect(await settings.loadPagePreviewsSwitch(TENANT)).toBe(false)
  })

  test("refuses a save whose If-Match names an older version and writes nothing", async () => {
    await settings.saveDocumentSettings(TENANT, tags(ON_TAG), { pagePreviewsToModel: false }, EDITOR)
    store.operations = []
    const stale = settings.saveDocumentSettings(TENANT, tags(ON_TAG), { pagePreviewsToModel: true }, EDITOR)
    await expect(stale).rejects.toMatchObject({ status: 412 })
    expect(store.row?.pagePreviewsToModel).toBe(false)
    expect(store.operations).toEqual(["insert:document_settings", "lock:document_settings"])
  })

  test("leaves the row and the tenant alone when the value does not change", async () => {
    await settings.saveDocumentSettings(TENANT, tags(ON_TAG), { pagePreviewsToModel: false }, EDITOR)
    store.operations = []
    const saved = await settings.saveDocumentSettings(TENANT, { kind: "any" }, { pagePreviewsToModel: false }, null)
    expect(saved.before.pagePreviewsToModel).toBe(false)
    expect(saved.view.pagePreviewsToModel).toBe(false)
    expect(store.row?.updatedBy).toBe(EDITOR)
    expect(store.operations).toEqual(["insert:document_settings", "lock:document_settings"])
  })

  test("delivers the default switch when the table is not there yet", async () => {
    store.missingTable = true
    expect(await settings.loadPagePreviewsSwitch(TENANT)).toBe(true)
  })
})

afterAll(() => {
  mock.restore()
})
