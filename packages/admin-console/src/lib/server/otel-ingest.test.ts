import { describe, expect, test } from "bun:test"
import { filterStorableSpans } from "./otel-ingest"

describe("filterStorableSpans", () => {
  const rows = [
    { tenantId: "t1", spanId: "a" },
    { tenantId: "t2", spanId: "b" },
    { tenantId: "t1", spanId: "c" },
    { tenantId: "t3", spanId: "d" },
  ]

  test("stores every span by default when no tenant opted out", () => {
    expect(filterStorableSpans(rows, new Set()).map((r) => r.spanId)).toEqual(["a", "b", "c", "d"])
  })

  test("drops spans only for tenants that turned span storage off", () => {
    const out = filterStorableSpans(rows, new Set(["t1"]))
    expect(out.map((r) => r.spanId)).toEqual(["b", "d"])
  })
})
