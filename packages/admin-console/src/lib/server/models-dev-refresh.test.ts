import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { ModelsDevFetch } from "./models-dev-fetch"

const CATALOGUE = {
  openai: { id: "openai", name: "OpenAI", models: { m: { id: "m", name: "M", limit: { context: 10, output: 5 } } } },
}

type Row = { id: string; data: unknown; etag: string | null }
type Write = { kind: "insert" | "update"; values: Record<string, unknown> }

const store: { rows: Row[]; writes: Write[]; sentEtags: (string | null)[]; next: ModelsDevFetch } = {
  rows: [],
  writes: [],
  sentEtags: [],
  next: { kind: "unchanged" },
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ limit: async () => store.rows }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          store.writes = [...store.writes, { kind: "update", values }]
        },
      }),
    }),
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        store.writes = [...store.writes, { kind: "insert", values }]
      },
    }),
  }),
}))

const failures = { next: null as Error | null }
const warnings: { message: string; fields: Record<string, unknown> }[] = []

mock.module("#lib/server/models-dev-fetch.ts", () => ({
  fetchModelsDevCatalogue: async (etag: string | null) => {
    store.sentEtags = [...store.sentEtags, etag]
    if (failures.next) throw failures.next
    return store.next
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    error: () => {},
    debug: () => {},
    warn: (message: string, fields: Record<string, unknown>) => {
      warnings.push({ message, fields })
    },
  },
}))

const { CATALOGUE_ETAG_PREFIX, refreshModelsDevCatalog, startModelsDevCatalogRefresh, stopModelsDevCatalogRefresh } =
  await import("./models-dev")
const stored = (etag: string) => `${CATALOGUE_ETAG_PREFIX}${etag}`

beforeEach(() => {
  store.rows = []
  store.writes = []
  store.sentEtags = []
  failures.next = null
  warnings.length = 0
})

describe("refreshModelsDevCatalog", () => {
  test("a first download stores the catalogue with its ETag", async () => {
    store.next = { kind: "updated", data: CATALOGUE, etag: '"cat-1"' }
    await refreshModelsDevCatalog()
    expect(store.sentEtags).toEqual([null])
    expect(store.writes).toHaveLength(1)
    expect(store.writes[0]).toMatchObject({ kind: "insert", values: { data: CATALOGUE, etag: stored('"cat-1"') } })
  })

  test("sends the stored ETag and, on 304, only records that the catalogue is current", async () => {
    store.rows = [{ id: "row-1", data: CATALOGUE, etag: stored('"cat-1"') }]
    store.next = { kind: "unchanged" }
    await refreshModelsDevCatalog()
    expect(store.sentEtags).toEqual(['"cat-1"'])
    expect(store.writes).toHaveLength(1)
    expect(Object.keys(store.writes[0]?.values ?? {})).toEqual(["fetchedAt"])
  })

  test("never sends the ETag of a stored catalogue that no longer parses", async () => {
    store.rows = [{ id: "row-1", data: { broken: true }, etag: stored('"cat-1"') }]
    store.next = { kind: "updated", data: CATALOGUE, etag: '"cat-2"' }
    await refreshModelsDevCatalog()
    expect(store.sentEtags).toEqual([null])
    expect(store.writes[0]).toMatchObject({ kind: "update", values: { data: CATALOGUE, etag: stored('"cat-2"') } })
  })

  test("downloads afresh when the stored catalogue was filtered by an older parser", async () => {
    store.rows = [{ id: "row-1", data: CATALOGUE, etag: '"cat-1"' }]
    store.next = { kind: "updated", data: CATALOGUE, etag: '"cat-1"' }
    await refreshModelsDevCatalog()
    expect(store.sentEtags).toEqual([null])
    expect(store.writes[0]).toMatchObject({ kind: "update", values: { etag: stored('"cat-1"') } })
  })
})

describe("stored ETag length", () => {
  test("stores no ETag when the tagged value would not fit the column", async () => {
    store.next = { kind: "updated", data: CATALOGUE, etag: `"${"a".repeat(508)}"` }
    await refreshModelsDevCatalog()
    expect(store.writes[0]).toMatchObject({ kind: "insert", values: { etag: null } })
  })
})

describe("startModelsDevCatalogRefresh", () => {
  test("logs a failed background refresh instead of hiding it", async () => {
    failures.next = new TypeError("fetch failed")
    startModelsDevCatalogRefresh(60_000)
    await Bun.sleep(10)
    stopModelsDevCatalogRefresh()
    expect(warnings).toEqual([
      {
        message: "models.dev catalogue refresh failed; keeping the stored catalogue",
        fields: { event: "models_dev.refresh_failed", errorName: "TypeError" },
      },
    ])
  })
})

afterAll(() => {
  mock.restore()
})
