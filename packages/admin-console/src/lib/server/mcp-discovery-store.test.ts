import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "mcp-discovery-store.ts"), "utf8")

const inventorySource = readFileSync(
  join((import.meta as ImportMeta & { dir: string }).dir, "mcp-discovery-inventory.ts"),
  "utf8",
)

function statementsAfter(text: string, marker: string): string[] {
  return text
    .split(marker)
    .slice(1)
    .map((segment) => {
      const end = segment.indexOf("\n\n")
      return end === -1 ? segment : segment.slice(0, end)
    })
}

describe("mcp-discovery-store — tenant scoping is structural", () => {
  test("every query the discovery store issues carries a tenant predicate", () => {
    const statements = [...statementsAfter(source, "db()\n"), ...statementsAfter(source, "tx\n")]
    expect(statements.length).toBeGreaterThan(0)
    for (const statement of statements) {
      expect(statement).toMatch(/tenantId/)
    }
  })

  test("every query the inventory module issues carries a tenant predicate", () => {
    const statements = statementsAfter(inventorySource, "db()\n")
    expect(statements.length).toBeGreaterThan(0)
    for (const statement of statements) {
      expect(statement).toMatch(/eq\(\w+\.tenantId, (input\.)?tenantId\)|and\(\.\.\.predicates\)/)
    }
  })

  test("the one predicate array the inventory module builds is seeded with the tenant", () => {
    expect(inventorySource).toMatch(/const predicates = \[eq\(mcpToolTable\.tenantId, input\.tenantId\)/)
    expect(inventorySource.match(/const predicates = /g)).toHaveLength(1)
  })

  test("no raw SQL is assembled by string concatenation", () => {
    for (const text of [source, inventorySource]) {
      expect(text).not.toMatch(/sql\.raw/)
      expect(text).not.toMatch(/execute\(`/)
    }
  })
})

describe("mcp-discovery-store — the store never invents an approval", () => {
  test("the only approvedDefinitionHash the store writes on ingest is the one the plan computed", () => {
    const writes = (source.match(/approvedDefinitionHash: [^,\n]+/g) ?? []).filter(
      (write) => !write.includes("mcpToolTable.approvedDefinitionHash"),
    )
    expect(writes).toEqual([
      "approvedDefinitionHash: insert.approvedDefinitionHash",
      "approvedDefinitionHash: update.approvedDefinitionHash } : {})",
    ])
  })

  test("an update writes the approval pin only when the plan re-pinned an approval made before the description joined the hash", () => {
    expect(source).toContain("...(update.repinned ? { approvedDefinitionHash: update.approvedDefinitionHash } : {})")
  })

  test("a discovery run moves the tenant default pin onto the catalogue it just wrote", () => {
    expect(source).toContain("advanceTenantDefaultCataloguePin({")
    const advance = source.slice(source.indexOf("advanceTenantDefaultCataloguePin({"))
    expect(advance.slice(0, 200)).toContain("catalogueVersion,")
  })

  test("the pin is only advanced onto a catalogue hash the discovery row actually holds", () => {
    expect(source).toContain("if (discovery?.catalogueHash) {")
  })

  test("the ingest path never sets approvedBy or approvedAt", () => {
    expect(source).not.toMatch(/approvedBy:/)
    expect(source).not.toMatch(/approvedAt:/)
  })

  test("only the inventory decision path sets an approval pin", () => {
    expect(inventorySource).toContain("approvedDefinitionHash: input.definitionHash")
    expect(inventorySource).toContain("approvedBy: input.approvedBy")
  })
})

describe("mcp-discovery-store — every run schedules the next one", () => {
  test("the next attempt and the failure streak come from the cadence module, not from numbers invented here", () => {
    expect(source).toContain('from "./mcp-discovery-cadence"')
    expect(source).toContain("nextMcpDiscoverySchedule({")
    expect(source).not.toMatch(/\d+_\d+\s*\*\s*\d/)
  })

  test("the discovery upsert reads the stored streak before it advances it", () => {
    const select = source.slice(source.indexOf("async function upsertDiscoveryRecord"))
    expect(select).toContain("consecutiveFailureCount: mcpServerDiscoveryTable.consecutiveFailureCount")
  })

  test("the discovery upsert writes both scheduling columns, so a failure cannot retry at full cadence", () => {
    const upsert = source.slice(source.indexOf("async function upsertDiscoveryRecord"))
    expect(upsert).toContain("nextAttemptAt: schedule.nextAttemptAt")
    expect(upsert).toContain("consecutiveFailureCount: schedule.consecutiveFailureCount")
  })

  test("the schedule is derived from the outcome status the run actually reached", () => {
    const upsert = source.slice(source.indexOf("async function upsertDiscoveryRecord"))
    expect(upsert).toMatch(/nextMcpDiscoverySchedule\(\{\s*status: input\.discoveryStatus/)
  })
})

describe("mcp-discovery-store — the tool plan is applied atomically", () => {
  test("inserts, updates and tombstones share one transaction", () => {
    expect(source).toMatch(/await db\(\)\.transaction\(async \(tx\) => \{/)
    const body = source.slice(source.indexOf("db().transaction"))
    expect(body).toContain("tx.insert(mcpToolTable)")
    expect(body).toMatch(/tx\s*\.update\(mcpToolTable\)/)
  })
})
