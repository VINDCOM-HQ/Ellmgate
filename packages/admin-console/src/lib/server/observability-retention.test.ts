import { describe, expect, mock, test } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"

mock.module("#db", () => ({
  withTenantDbTransaction: () => {
    throw new Error("database must not be touched in unit tests")
  },
  db: () => {
    throw new Error("database must not be touched in unit tests")
  },
}))

const retention = await import("./observability-retention")
const dialect = new PgDialect()
const NOW = new Date("2026-10-08T00:00:00.000Z")
const TENANT = "a0000000-0000-4000-8000-000000000001"

function row(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    tenantId: TENANT,
    applicationLogDays: 30,
    traceSpanDays: 30,
    auditTrailDays: 365,
    updatedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as Parameters<typeof retention.planRetentionTargets>[2][number]
}

function daysBefore(days: number): string {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString()
}

describe("planRetentionTargets", () => {
  test("uses the defaults when a tenant has no policy row", () => {
    const targets = retention.planRetentionTargets(NOW, [TENANT], [])
    const byTable = Object.fromEntries(
      targets.filter((t) => t.tenantId === TENANT).map((t) => [t.table, t.before.toISOString()]),
    )
    expect(byTable).toEqual({
      application_log: daysBefore(30),
      trace_span: daysBefore(30),
      audit_trail: daysBefore(365),
      audit_ingest_receipt: daysBefore(365),
      mcp_tool_call_capture: NOW.toISOString(),
      integration_observed_client_tool: daysBefore(30),
    })
  })

  test("keeps audit ingest receipts at least as long as the audit trail", () => {
    for (const auditTrailDays of [30, 365, 730]) {
      const targets = retention.planRetentionTargets(NOW, [TENANT], [row({ auditTrailDays })])
      const audit = targets.find((t) => t.table === "audit_trail")
      const receipts = targets.find((t) => t.table === "audit_ingest_receipt")
      expect(receipts?.before.getTime()).toBe(audit?.before.getTime() ?? Number.NaN)
    }
  })

  test("purges captured MCP tool calls once their own retention expiry has passed", () => {
    const targets = retention.planRetentionTargets(NOW, [TENANT], [row({ traceSpanDays: 7 })])
    expect(targets.find((t) => t.table === "mcp_tool_call_capture")).toEqual({
      table: "mcp_tool_call_capture",
      tenantId: TENANT,
      before: NOW,
    })
  })

  test("honours a configured policy", () => {
    const targets = retention.planRetentionTargets(
      NOW,
      [TENANT],
      [row({ applicationLogDays: 7, traceSpanDays: 14, auditTrailDays: 730 })],
    )
    const audit = targets.find((t) => t.table === "audit_trail")
    expect(audit?.before.toISOString()).toBe(daysBefore(730))
    expect(targets.find((t) => t.table === "trace_span")?.before.toISOString()).toBe(daysBefore(14))
  })

  test("never purges audit rows younger than 365 days even if a stored row is lower", () => {
    const targets = retention.planRetentionTargets(NOW, [TENANT], [row({ auditTrailDays: 30 })])
    expect(targets.find((t) => t.table === "audit_trail")?.before.toISOString()).toBe(daysBefore(365))
  })

  test("keeps tenant-less system log rows for the longest configured log window", () => {
    const targets = retention.planRetentionTargets(NOW, [TENANT], [row({ applicationLogDays: 90 })])
    const system = targets.find((t) => t.tenantId === null)
    expect(system).toEqual({ table: "application_log", tenantId: null, before: new Date(daysBefore(90)) })
  })
})

describe("purgeBatchSql", () => {
  test("expires observed names by last seen time using the full scoped key", () => {
    const query = dialect.sqlToQuery(retention.purgeBatchSql({
      table: "integration_observed_client_tool", tenantId: TENANT, before: new Date(daysBefore(30)),
    }, 500))
    expect(query.sql).toContain('"last_seen_at" <')
    expect(query.sql).not.toContain("gateway_mcp_tool_allowlist")
    expect(retention.planRetentionTargets(NOW, [TENANT], []).some((target) => String(target.table) === "gateway_mcp_tool_allowlist")).toBe(false)
    expect(query.sql).toContain('"integration_access_key_id"')
    expect(query.sql).toContain("FOR UPDATE SKIP LOCKED")
    expect(query.params).toEqual([TENANT, daysBefore(30), 500])
  })
  test("deletes in bounded, skip-locked batches scoped to one tenant and older than the cutoff", () => {
    const query = dialect.sqlToQuery(
      retention.purgeBatchSql({ table: "trace_span", tenantId: TENANT, before: new Date(daysBefore(30)) }, 500),
    )
    const text = query.sql.toLowerCase()
    expect(text).toContain('delete from "trace_span"')
    expect(text).toContain("for update skip locked")
    expect(text).toContain('"start_time" <')
    expect(query.params).toEqual([TENANT, daysBefore(30), 500])
  })

  test("targets system rows with IS NULL and never binds a foreign tenant", () => {
    const query = dialect.sqlToQuery(
      retention.purgeBatchSql({ table: "application_log", tenantId: null, before: new Date(daysBefore(30)) }, 10),
    )
    expect(query.sql.toLowerCase()).toContain('"tenant_id" is null')
    expect(query.params).toEqual([daysBefore(30), 10])
  })

  test("uses created_at for the audit trail and only removes a contiguous chain prefix", () => {
    const query = dialect.sqlToQuery(
      retention.purgeBatchSql({ table: "audit_trail", tenantId: TENANT, before: new Date(daysBefore(365)) }, 10),
    )
    const text = query.sql.toLowerCase()
    expect(text).toContain('delete from "audit_trail"')
    expect(text).toContain("expired.created_at <")
    expect(text).toContain("expired.chain_seq < coalesce")
    expect(text).toContain("order by expired.chain_seq nulls first")
    expect(query.params).toEqual([TENANT, daysBefore(365), daysBefore(365), 10])
  })
})

describe("purgeBatchSql for audit ingest receipts", () => {
  test("deletes receipts older than the audit cutoff for one tenant, skip-locked and bounded", () => {
    const target = { table: "audit_ingest_receipt" as const, tenantId: TENANT, before: new Date(daysBefore(365)) }
    const query = dialect.sqlToQuery(retention.purgeBatchSql(target, 25))
    const text = query.sql.toLowerCase()
    expect(text).toContain('delete from "audit_ingest_receipt"')
    expect(text).toContain('"created_at" <')
    expect(text).toContain("for update skip locked")
    expect(query.params).toEqual([TENANT, daysBefore(365), 25])
    expect(dialect.sqlToQuery(retention.purgeWithSiemAccountingSql(target, 25)).sql).toBe(query.sql)
  })
})

describe("purgeBatchSql for captured MCP tool calls", () => {
  test("deletes rows past retention_expires_at for one tenant, skip-locked and bounded", () => {
    const query = dialect.sqlToQuery(
      retention.purgeBatchSql({ table: "mcp_tool_call_capture", tenantId: TENANT, before: NOW }, 50),
    )
    const text = query.sql.toLowerCase()
    expect(text).toContain('delete from "mcp_tool_call_capture"')
    expect(text).toContain('"retention_expires_at" <')
    expect(text).toContain("for update skip locked")
    expect(query.params).toEqual([TENANT, NOW.toISOString(), 50])
  })

  test("never charges a captured call purge to SIEM export accounting", () => {
    const target = { table: "mcp_tool_call_capture" as const, tenantId: TENANT, before: NOW }
    const plain = dialect.sqlToQuery(retention.purgeBatchSql(target, 5)).sql
    expect(dialect.sqlToQuery(retention.purgeWithSiemAccountingSql(target, 5)).sql).toBe(plain)
  })
})

describe("sweepTargets", () => {
  const target = { table: "application_log" as const, tenantId: TENANT, before: new Date(daysBefore(30)) }

  test("keeps deleting full batches until a short batch arrives", async () => {
    const counts = [retention.OBSERVABILITY_RETENTION_BATCH_SIZE, retention.OBSERVABILITY_RETENTION_BATCH_SIZE, 12]
    const outcome = await retention.sweepTargets([target], async () => counts.shift() ?? 0)
    expect(outcome).toEqual({
      kind: "swept",
      tallies: [
        { table: "application_log", tenantId: TENANT, deleted: retention.OBSERVABILITY_RETENTION_BATCH_SIZE * 2 + 12 },
      ],
    })
  })

  test("stops immediately when another replica holds the advisory lock", async () => {
    const seen: string[] = []
    const outcome = await retention.sweepTargets([target, { ...target, table: "trace_span" }], async (current) => {
      seen.push(current.table)
      return null
    })
    expect(outcome.kind).toBe("locked")
    expect(seen).toEqual(["application_log"])
  })

  test("bounds the work per target", async () => {
    let calls = 0
    await retention.purgeTarget(target, async () => {
      calls += 1
      return retention.OBSERVABILITY_RETENTION_BATCH_SIZE
    })
    expect(calls).toBe(retention.OBSERVABILITY_RETENTION_MAX_BATCHES)
  })
})

describe("retentionPurgeAuditRow", () => {
  test("records the purge against the system actor with the retention job as subject, never the tenant id", () => {
    const row = retention.retentionPurgeAuditRow(TENANT, [{ table: "trace_span", tenantId: TENANT, deleted: 4 }], NOW)
    expect(row).toEqual({
      tenantId: TENANT,
      actorId: "00000000-0000-0000-0000-000000000000",
      actorEmail: retention.RETENTION_ACTOR_EMAIL,
      action: "retention_purge",
      resource: "observability_retention",
      resourceId: TENANT,
      details: { deleted: { trace_span: 4 }, sweptAt: NOW.toISOString(), subject: "observability-retention" },
      ipAddress: "system",
    })
  })
})
