import { describe, expect, it } from "bun:test"
import { EMPTY_AUDIT_LOG_FILTERS, auditLogListUrl } from "./audit-log-query"

describe("auditLogListUrl", () => {
  it("asks for the first page with only the page size when no filter is set", () => {
    expect(auditLogListUrl(EMPTY_AUDIT_LOG_FILTERS, null, 50)).toBe("/api/v1/audit-trail?limit=50")
  })

  it("sends every filter that is set, trimmed, with local times as UTC instants", () => {
    const url = auditLogListUrl(
      {
        from: "2026-11-01T09:30",
        to: "",
        actor: "  admin@corp.example ",
        action: "gateway.chat.",
        source: "gateway",
      },
      null,
      25,
    )
    const params = new URL(url, "http://localhost").searchParams
    expect(params.get("from")).toBe(new Date("2026-11-01T09:30").toISOString())
    expect(params.has("to")).toBe(false)
    expect(params.get("actor")).toBe("admin@corp.example")
    expect(params.get("action")).toBe("gateway.chat.")
    expect(params.get("source")).toBe("gateway")
    expect(params.get("limit")).toBe("25")
  })

  it("carries the cursor for the next page", () => {
    const params = new URL(auditLogListUrl(EMPTY_AUDIT_LOG_FILTERS, "abc", 50), "http://localhost").searchParams
    expect(params.get("cursor")).toBe("abc")
  })

  it("drops a time it cannot read instead of sending it", () => {
    const url = auditLogListUrl({ ...EMPTY_AUDIT_LOG_FILTERS, from: "not a time" }, null, 50)
    expect(url).toBe("/api/v1/audit-trail?limit=50")
  })
})
