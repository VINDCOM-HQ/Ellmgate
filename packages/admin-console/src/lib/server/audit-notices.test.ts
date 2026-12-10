import { describe, expect, it } from "bun:test"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import {
  AUDIT_NOTICE_SCAN_LIMIT,
  AUDIT_NOTICE_WINDOW_DAYS,
  assembleGatewayDropped,
  auditNoticeWindowStart,
  gatewayDroppedByKindSql,
  gatewayDroppedTotalsSql,
  readAuditNotices,
} from "./audit-notices"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0)

function rendered(query: SQL) {
  return new PgDialect().sqlToQuery(query)
}

describe("audit notice SQL", () => {
  it("reads only the tenant's gateway drop summaries of the last 30 days, bounded", () => {
    const since = auditNoticeWindowStart(NOW)
    expect(since.getTime()).toBe(NOW - AUDIT_NOTICE_WINDOW_DAYS * 86_400_000)
    for (const query of [gatewayDroppedTotalsSql(TENANT, since), gatewayDroppedByKindSql(TENANT, since)]) {
      const { sql, params } = rendered(query)
      expect(params).toEqual(
        expect.arrayContaining([TENANT, "gateway.audit.dropped", since.toISOString(), AUDIT_NOTICE_SCAN_LIMIT]),
      )
      expect(sql).toContain('"audit_trail"."tenant_id" = $1')
    }
  })

  it("sums the entries per kind and reason in SQL", () => {
    const { sql } = rendered(gatewayDroppedByKindSql(TENANT, auditNoticeWindowStart(NOW)))
    expect(sql).toContain("jsonb_array_elements")
    expect(sql).toContain("GROUP BY 1, 2")
  })
})

describe("assembleGatewayDropped", () => {
  it("reports nothing when no summary was recorded", () => {
    expect(assembleGatewayDropped(undefined, [])).toEqual({
      events: 0,
      dropped: 0,
      firstDroppedAt: null,
      lastDroppedAt: null,
      byKind: [],
    })
  })
})

describe("readAuditNotices", () => {
  it("parses the driver rows and keeps only known kinds and reasons", async () => {
    const executed: string[] = []
    const notices = await readAuditNotices(TENANT, NOW, async (query) => {
      const { sql } = rendered(query)
      executed.push(sql.includes("jsonb_array_elements") ? "kinds" : "totals")
      if (sql.includes("jsonb_array_elements")) {
        return [
          { kind: "chat_outcome", reason: "outbox_full", dropped: "12" },
          { kind: "tool_approval", reason: "undeliverable", dropped: 3 },
          { kind: "unknown_kind", reason: "outbox_full", dropped: 1 },
        ]
      }
      return [
        {
          events: 2,
          dropped: "15",
          first_dropped_at: "2026-12-01T00:00:00.000Z",
          last_dropped_at: "2026-12-02T00:00:00.000Z",
        },
      ]
    })
    expect(executed).toEqual(["totals", "kinds"])
    expect(notices).toEqual({
      gatewayDropped: {
        events: 2,
        dropped: 15,
        firstDroppedAt: "2026-12-01T00:00:00.000Z",
        lastDroppedAt: "2026-12-02T00:00:00.000Z",
        byKind: [
          { kind: "chat_outcome", reason: "outbox_full", dropped: 12 },
          { kind: "tool_approval", reason: "undeliverable", dropped: 3 },
        ],
      },
    })
  })

  it("skips the per-kind query when nothing was dropped", async () => {
    const executed: string[] = []
    const notices = await readAuditNotices(TENANT, NOW, async (query) => {
      executed.push(rendered(query).sql)
      return [{ events: 0, dropped: 0, first_dropped_at: null, last_dropped_at: null }]
    })
    expect(executed).toHaveLength(1)
    expect(notices.gatewayDropped.dropped).toBe(0)
  })
})
