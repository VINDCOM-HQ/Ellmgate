import { describe, expect, it } from "bun:test"
import { and } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { AuditLogFilters, auditLogConditions, auditLogFilterSummary } from "./audit-log-filters"

const Query = AuditLogFilters.Query
const dialect = new PgDialect()
const ACTOR_ID = "b1000000-0000-4000-8000-000000000001"

function rendered(query: Record<string, string>) {
  const filters = Query.parse(query)
  const condition = and(...auditLogConditions(filters))
  if (!condition) return { sql: "", params: [] as unknown[] }
  return dialect.sqlToQuery(condition)
}

describe("AuditLogFilters", () => {
  it("accepts every filter together", () => {
    const parsed = Query.safeParse({
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-02T00:00:00+10:00",
      actor: "admin@corp.example",
      action: "gateway.chat.",
      source: "gateway",
    })
    expect(parsed.success).toBe(true)
  })

  it.each([
    ["a date without a time", { from: "2026-11-01" }],
    ["text for a time", { to: "yesterday" }],
    ["an unknown source", { source: "bot" }],
    ["an action with a wildcard", { action: "gateway%" }],
    ["an action with a space", { action: "gateway chat" }],
    ["an empty actor", { actor: "" }],
    ["a very long actor", { actor: "a".repeat(321) }],
    ["an end before the start", { from: "2026-11-02T00:00:00Z", to: "2026-11-01T00:00:00Z" }],
    ["an unknown filter", { tenantId: "f9000000-0000-4000-8000-000000000009" }],
    ["an unknown activity", { activity: "tool_call" }],
  ])("rejects %s", (_name, query) => {
    expect(Query.safeParse(query).success).toBe(false)
  })
})

describe("auditLogConditions", () => {
  it("adds nothing without filters", () => {
    expect(auditLogConditions(Query.parse({}))).toEqual([])
  })

  it("bounds the time window on created_at, inclusive at both ends", () => {
    const query = rendered({ from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z" })
    expect(query.sql).toContain('"audit_trail"."created_at" >= $1')
    expect(query.sql).toContain('"audit_trail"."created_at" <= $2')
  })

  it("matches an actor id exactly and an actor email as escaped text", () => {
    expect(rendered({ actor: ACTOR_ID }).params).toContain(ACTOR_ID)
    const byEmail = rendered({ actor: "ad_min@corp.example" })
    expect(byEmail.sql).toContain('"audit_trail"."actor_email" ilike')
    expect(byEmail.params).toContain("%ad\\_min@corp.example%")
  })

  it("matches an action prefix with wildcards escaped", () => {
    const query = rendered({ action: "agent.tool_call" })
    expect(query.sql).toContain('"audit_trail"."action" like')
    expect(query.params).toContain("agent.tool\\_call%")
  })

  it("selects device events by the agent_pep resource", () => {
    const query = rendered({ source: "device" })
    expect(query.sql).toContain('"audit_trail"."resource" = ')
    expect(query.params).toContain("agent_pep")
  })

  it("selects gateway events by the gateway action and resource prefixes", () => {
    const query = rendered({ source: "gateway" })
    expect(query.params).toEqual(expect.arrayContaining(["gateway.%", "gateway\\_%"]))
  })

  it("matches a fingerprint against device patterns and attempted usernames only as a parameter", () => {
    const fingerprint = `hmac-sha256:v2:${"a".repeat(64)}`
    const query = rendered({ fingerprint })
    expect(query.sql).toContain("-> 'eventDetails' ->> 'pattern' =")
    expect(query.sql).toContain("->> 'usernameHash' =")
    expect(query.params).toEqual([fingerprint, fingerprint])
  })

  it("refuses a fingerprint filter that is not a fingerprint", () => {
    expect(AuditLogFilters.Query.safeParse({ fingerprint: "git push" }).success).toBe(false)
    expect(AuditLogFilters.Query.safeParse({ fingerprint: `sha256:${"b".repeat(64)}` }).success).toBe(true)
  })

  it("selects harness activity as device events with one of its actions, as parameters", () => {
    const all = rendered({ activity: "harness" })
    expect(all.sql).toContain('"audit_trail"."action" in')
    expect(all.sql).toContain('"audit_trail"."resource" = ')
    expect(all.params).toEqual(expect.arrayContaining(["agent_pep", "agent.tool_call.trigger_fired", "agent.tool_call.lesson_retired"]))
    expect(all.params).toHaveLength(10)
    const triggers = rendered({ activity: "harness_triggers" })
    expect(triggers.params).toEqual(["agent.tool_call.trigger_fired", "agent.tool_call.trigger_refused", "agent_pep"])
    expect(rendered({ activity: "lessons" }).params).toContain("agent.tool_call.lesson_refused")
    expect(rendered({ activity: "improvement_loop" }).params).toContain("agent.tool_call.loop_selected")
  })

  it("selects admin events as everything that is not a device or gateway event", () => {
    const query = rendered({ source: "admin" })
    expect(query.sql).toContain("not")
    expect(query.params).toEqual(expect.arrayContaining(["agent_pep", "gateway.%", "gateway\\_%"]))
  })
})

describe("auditLogFilterSummary", () => {
  it("records which filters were used without the actor value", () => {
    expect(
      auditLogFilterSummary(Query.parse({ actor: "admin@corp.example", source: "device", action: "agent." })),
    ).toEqual({ filters: ["action", "actor", "source"], source: "device", action: "agent." })
  })

  it("records the activity filter", () => {
    expect(auditLogFilterSummary(Query.parse({ activity: "harness_triggers" }))).toEqual({
      filters: ["activity"],
      activity: "harness_triggers",
    })
  })
})
