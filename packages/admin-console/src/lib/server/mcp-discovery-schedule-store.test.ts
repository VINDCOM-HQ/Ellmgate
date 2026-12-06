import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = readFileSync(
  join((import.meta as ImportMeta & { dir: string }).dir, "mcp-discovery-schedule-store.ts"),
  "utf8",
)

function statementBody(marker: string): string {
  const start = source.indexOf(marker)
  expect(start).toBeGreaterThan(-1)
  const next = source.indexOf("\nasync function ", start + marker.length)
  return source.slice(start, next === -1 ? source.length : next)
}

describe("mcp-discovery-schedule-store — the sweep only offers what the console can discover", () => {
  const due = statementBody("async function listDueServers")

  test("the due query is an allowlist of credential modes, not a denylist", () => {
    expect(due).toContain("inArray(mcpServerTable.credentialMode, [...MCP_DISCOVERY_CONSOLE_CREDENTIAL_MODES])")
    expect(due).not.toContain("per_user_oauth")
    expect(due).not.toContain("notInArray")
  })

  test("a disabled, unapproved, non-remote or endpointless server is never offered", () => {
    expect(due).toContain('eq(mcpServerTable.type, "remote")')
    expect(due).toContain("eq(mcpServerTable.enabled, true)")
    expect(due).toContain('eq(mcpServerTable.approvalState, "approved")')
    expect(due).toContain("isNotNull(mcpServerTable.url)")
  })

  test("a server with no discovery row at all is offered, which is what a fresh deployment has", () => {
    expect(due).toContain("leftJoin")
    expect(due).toContain("isNull(mcpServerDiscoveryTable.nextAttemptAt)")
    expect(due).toContain("lte(mcpServerDiscoveryTable.nextAttemptAt, input.now)")
  })

  test("the join binds the discovery row to its server by tenant as well as id", () => {
    expect(due).toContain("eq(mcpServerDiscoveryTable.tenantId, mcpServerTable.tenantId)")
    expect(due).toContain("eq(mcpServerDiscoveryTable.mcpServerId, mcpServerTable.id)")
  })

  test("the page is bounded and the oldest due server goes first", () => {
    expect(due).toContain(".limit(input.limit)")
    expect(due).toContain("ASC NULLS FIRST")
  })

  test("a missing failure count reads as zero rather than as undefined", () => {
    expect(due).toContain("row.consecutiveFailureCount ?? 0")
  })
})

describe("mcp-discovery-schedule-store — one endpoint, one call", () => {
  const claim = statementBody("async function claimServer")

  test("the claim is a single conditional upsert, so two console instances cannot both win", () => {
    expect(claim).toContain(".insert(mcpServerDiscoveryTable)")
    expect(claim).toContain("onConflictDoUpdate")
    expect(claim).toContain("setWhere")
    expect(claim).toContain(".returning(")
    expect(claim).toContain("return claimed.length > 0")
  })

  test("the claim only wins a row that is actually due", () => {
    const setWhere = claim.slice(claim.indexOf("setWhere"))
    expect(setWhere).toContain("isNull(mcpServerDiscoveryTable.nextAttemptAt)")
    expect(setWhere).toContain("lte(mcpServerDiscoveryTable.nextAttemptAt, input.now)")
  })

  test("winning the claim pushes the next attempt out by the lease, not by a guess", () => {
    expect(claim).toContain("new Date(input.now.getTime() + input.leaseMs)")
  })
})

describe("mcp-discovery-schedule-store — a save marks a row due and resets the streak", () => {
  const requeue = statementBody("async function requeueServer")

  test("requeueing sets the next attempt to now and clears the failure streak", () => {
    expect(requeue).toContain("nextAttemptAt: input.now")
    expect(requeue).toContain("consecutiveFailureCount: 0")
  })

  test("requeueing works whether or not a discovery row already exists", () => {
    expect(requeue).toContain(".insert(mcpServerDiscoveryTable)")
    expect(requeue).toContain("onConflictDoUpdate")
  })
})

describe("mcp-discovery-schedule-store — tenant scoping and the blast radius", () => {
  test("every per-server statement carries the tenant alongside the server id", () => {
    for (const marker of [
      "async function claimServer",
      "async function requeueServer",
      "async function hasSyncedCatalogue",
    ]) {
      const body = statementBody(marker)
      expect(body).toMatch(/tenantId: input\.tenantId|mcpServerDiscoveryTable\.tenantId, input\.tenantId/)
      expect(body).toMatch(/mcpServerId: input\.mcpServerId|mcpServerDiscoveryTable\.mcpServerId, input\.mcpServerId/)
    }
  })

  test("the store writes only the discovery row and the audit trail", () => {
    const written = [...source.matchAll(/\.(?:insert|update|delete)\((\w+)\)/g)].map((match) => match[1])
    expect(new Set(written)).toEqual(new Set(["mcpServerDiscoveryTable", "auditTrailTable"]))
  })

  test("the store never touches a tool, a grant or the server row itself", () => {
    expect(source).not.toContain("mcpToolTable")
    expect(source).not.toContain("mcp_tool")
    expect(source).not.toContain(".update(mcpServerTable)")
  })

  test("no raw SQL is assembled by string concatenation", () => {
    expect(source).not.toMatch(/sql\.raw/)
    expect(source).not.toMatch(/execute\(`/)
  })
})

describe("mcp-discovery-schedule-store — the audit row an administrator reads", () => {
  const audit = statementBody("async function recordAudit")

  test("an automatic run is its own action, distinguishable from an administrator's refresh", () => {
    expect(source).toContain('const AUTO_DISCOVERY_ACTION = "mcp.tools.auto_refresh"')
    expect(audit).toContain("action: AUTO_DISCOVERY_ACTION")
    expect(audit).not.toContain("mcp.tools.refresh")
  })

  test("the row names the server it is about and the trigger that caused it", () => {
    expect(audit).toContain('resource: "mcp_server"')
    expect(audit).toContain("resourceId: entry.mcpServerId")
    expect(audit).toContain("trigger: entry.trigger")
  })

  test("the failure reason and the streak are on the row, so a log is not required", () => {
    expect(audit).toContain("discoveryStatus: entry.discoveryStatus")
    expect(audit).toContain("consecutiveFailureCount: entry.consecutiveFailureCount")
    expect(audit).toContain("errorCode: entry.errorCode")
  })

  test("no credential and no header can reach the audit row", () => {
    expect(audit).not.toMatch(/headers|token|credential[^M]/i)
  })
})
