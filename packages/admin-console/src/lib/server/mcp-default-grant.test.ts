import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableName } from "drizzle-orm"

const TENANT = "22220000-0000-4000-8000-000000000001"
const SERVER = "22220000-0000-4000-8000-0000000000b1"
const USER = "22220000-0000-4000-8000-0000000000a1"
const HASH = "b".repeat(64)

type Row = Record<string, unknown>

interface InsertCall {
  readonly table: string
  readonly values: Row
  readonly conflictIgnored: boolean
}

interface UpdateCall {
  readonly table: string
  readonly set: Row
}

const inserts: InsertCall[] = []
const updates: UpdateCall[] = []

function makeDb() {
  return {
    insert(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        values(values: Row) {
          let conflictIgnored = false
          let recorded = false
          const record = () => {
            if (recorded) return
            recorded = true
            inserts.push({ table: tableName, values, conflictIgnored })
          }
          const builder = {
            onConflictDoNothing() {
              conflictIgnored = true
              return builder
            },
            then(resolve: (value: unknown) => unknown) {
              record()
              return Promise.resolve(resolve(undefined))
            },
          }
          return builder
        },
      }
    },
    update(table: unknown) {
      const tableName = getTableName(table as never)
      return {
        set(values: Row) {
          updates.push({ table: tableName, set: values })
          return {
            where() {
              return Promise.resolve(undefined)
            },
          }
        },
      }
    },
  }
}

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) =>
    fn(makeDb()),
}))

const {
  MCP_UNPINNED_CATALOGUE_HASH,
  advanceTenantDefaultCataloguePin,
  resolveSeedCataloguePin,
  seedTenantDefaultServerGrant,
} = await import("./mcp-default-grant")

beforeEach(() => {
  inserts.length = 0
  updates.length = 0
})

describe("resolveSeedCataloguePin", () => {
  test("a server with no discovery yet pins the unpinned sentinel at version zero", () => {
    expect(resolveSeedCataloguePin({ catalogueHash: null, catalogueVersion: null })).toEqual({
      hash: MCP_UNPINNED_CATALOGUE_HASH,
      version: 0,
    })
  })

  test("a server with a discovered catalogue pins that catalogue", () => {
    expect(resolveSeedCataloguePin({ catalogueHash: HASH, catalogueVersion: 4 })).toEqual({ hash: HASH, version: 4 })
  })

  test("a catalogue hash that is not 64 lower-case hex is refused and falls back to the sentinel", () => {
    expect(resolveSeedCataloguePin({ catalogueHash: "not-a-hash", catalogueVersion: 3 })).toEqual({
      hash: MCP_UNPINNED_CATALOGUE_HASH,
      version: 3,
    })
    expect(resolveSeedCataloguePin({ catalogueHash: HASH.toUpperCase(), catalogueVersion: 3 })).toEqual({
      hash: MCP_UNPINNED_CATALOGUE_HASH,
      version: 3,
    })
  })
})

describe("seedTenantDefaultServerGrant", () => {
  test("configuring a server writes a real tenant_default allow row, not a rule hidden in code", async () => {
    await seedTenantDefaultServerGrant({
      tenantId: TENANT,
      mcpServerId: SERVER,
      createdBy: USER,
      createdByEmail: "admin@ellmgate.invalid",
    })

    expect(inserts).toHaveLength(1)
    const call = inserts[0]!
    expect(call.table).toBe("mcp_server_grant")
    expect(call.values.tenantId).toBe(TENANT)
    expect(call.values.mcpServerId).toBe(SERVER)
    expect(call.values.principalType).toBe("tenant_default")
    expect(call.values.effect).toBe("allow")
    expect(call.values.enabled).toBe(true)
    expect(call.values.createdBy).toBe(USER)
    expect(call.values.createdByEmail).toBe("admin@ellmgate.invalid")
  })

  test("the seeded row names exactly one principal, and it is the tenant default", async () => {
    await seedTenantDefaultServerGrant({ tenantId: TENANT, mcpServerId: SERVER, createdBy: null, createdByEmail: null })
    const values = inserts[0]!.values
    expect(values.principalUserId).toBeNull()
    expect(values.principalRoleId).toBeNull()
    expect(values.principalDepartmentId).toBeNull()
    expect(values.principalAgentPersonaId).toBeNull()
    expect(values.principalIntegrationAccessKeyId).toBeNull()
  })

  test("an administrator's own grant for this scope is never overwritten", async () => {
    await seedTenantDefaultServerGrant({ tenantId: TENANT, mcpServerId: SERVER, createdBy: null, createdByEmail: null })
    expect(inserts[0]!.conflictIgnored).toBe(true)
  })
})

describe("advanceTenantDefaultCataloguePin", () => {
  test("a discovery run moves the tenant default pin onto the catalogue it just wrote", async () => {
    await advanceTenantDefaultCataloguePin({
      tenantId: TENANT,
      mcpServerId: SERVER,
      catalogueHash: HASH,
      catalogueVersion: 7,
    })

    expect(updates).toHaveLength(1)
    expect(updates[0]!.table).toBe("mcp_server_grant")
    expect(updates[0]!.set).toEqual({ pinnedCatalogueHash: HASH, pinnedCatalogueVersion: 7 })
  })

  test("a discovery run never resurrects a tenant default grant an administrator deleted", async () => {
    await advanceTenantDefaultCataloguePin({
      tenantId: TENANT,
      mcpServerId: SERVER,
      catalogueHash: HASH,
      catalogueVersion: 7,
    })
    expect(inserts).toHaveLength(0)
  })

  test("an unusable catalogue hash advances nothing at all", async () => {
    await advanceTenantDefaultCataloguePin({
      tenantId: TENANT,
      mcpServerId: SERVER,
      catalogueHash: "not-a-hash",
      catalogueVersion: 7,
    })
    expect(updates).toHaveLength(0)
  })
})

describe("mcp-default-grant — narrowing stays intact", () => {
  const source = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "mcp-default-grant.ts"), "utf8")

  test("the module only ever writes the tenant_default principal", () => {
    expect(source).toContain('principalType: "tenant_default"')
    expect(source).not.toMatch(/principalType: "(user|role|department|agent_persona|integration_access_key)"/)
  })

  test("the module never writes a deny and never disables a grant", () => {
    expect(source).not.toMatch(/effect: "deny"/)
    expect(source).not.toMatch(/enabled: false/)
  })

  test("the pin advance is an update only, so a deleted default is never recreated", () => {
    const advance = source.slice(source.indexOf("export async function advanceTenantDefaultCataloguePin"))
    expect(advance).not.toContain(".insert(")
  })

  test("every statement carries a tenant predicate", () => {
    const statements = source
      .split("db()")
      .slice(1)
      .map((segment) => segment.slice(0, segment.indexOf("\n\n") === -1 ? segment.length : segment.indexOf("\n\n")))
    expect(statements.length).toBeGreaterThan(0)
    for (const statement of statements) expect(statement).toMatch(/tenantId/)
  })
})
