import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const dialect = new PgDialect()
const captured: { conditions: SQL[]; rows: unknown[] } = { conditions: [], rows: [] }

function chain() {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(captured.rows).then(resolve),
  }
  node.from = () => node
  node.limit = () => node
  node.where = (condition: SQL) => {
    captured.conditions.push(condition)
    return node
  }
  return node
}

mock.module("#db", () => ({ db: () => ({ select: () => chain() }) }))

const { resolveGatewayUserId, resolveDbUserIdForTenant } = await import("./gateway-user")

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const USER_DB_ID = "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd"
const IDP_OID = "7b77f1b0-76d2-4110-8bde-fc646ac956a1"

function queries(): { sql: string; params: unknown[] }[] {
  return captured.conditions.map((condition) => dialect.sqlToQuery(condition))
}

beforeEach(() => {
  captured.conditions = []
  captured.rows = []
})

describe("resolveGatewayUserId", () => {
  it("resolves the gateway principal on the console user id only", async () => {
    captured.rows = [{ id: USER_DB_ID, enabled: true, suspendedAt: null, idpUserId: "local:a@example.test" }]
    const user = await resolveGatewayUserId(TENANT_ID, USER_DB_ID)
    expect(user.id).toBe(USER_DB_ID)
    const [query, ...rest] = queries()
    expect(rest).toEqual([])
    expect(query?.sql).toContain('"user"."id" = $2')
    expect(query?.sql).not.toContain("idp_user_id")
    expect(query?.sql).not.toContain("entra_object_id")
  })

  it("never falls back to the IdP subject columns, so an IdP subject equal to another user's console id cannot pick that user", async () => {
    await expect(resolveGatewayUserId(TENANT_ID, IDP_OID)).rejects.toMatchObject({ status: 404 })
    expect(queries().every((query) => !query.sql.includes("idp_user_id") && !query.sql.includes("entra_object_id"))).toBe(
      true,
    )
  })

  it("answers 404 without querying for a principal that is not a console user id", async () => {
    await expect(resolveGatewayUserId(TENANT_ID, "local:a@example.test")).rejects.toMatchObject({ status: 404 })
    expect(queries()).toEqual([])
  })

  it("answers 400 for an empty principal", async () => {
    await expect(resolveGatewayUserId(TENANT_ID, "  ")).rejects.toMatchObject({ status: 400 })
  })
})

describe("resolveDbUserIdForTenant", () => {
  it("returns null for an empty identity without querying", async () => {
    expect(await resolveDbUserIdForTenant(TENANT_ID, null, "idp")).toBeNull()
    expect(await resolveDbUserIdForTenant(TENANT_ID, "  ", "idp")).toBeNull()
    expect(queries()).toEqual([])
  })

  it("matches each caller on the column of its own subject space", async () => {
    captured.rows = [{ id: USER_DB_ID }]
    expect(await resolveDbUserIdForTenant(TENANT_ID, USER_DB_ID, "console")).toBe(USER_DB_ID)
    expect(await resolveDbUserIdForTenant(TENANT_ID, IDP_OID, "entra")).toBe(USER_DB_ID)
    expect(await resolveDbUserIdForTenant(TENANT_ID, USER_DB_ID, "idp")).toBe(USER_DB_ID)
    const [byConsole, byEntra, byIdp] = queries()
    expect(byConsole?.sql).toContain('"user"."id" = $2')
    expect(byEntra?.sql).toContain('"user"."entra_object_id" = $2')
    expect(byEntra?.sql).not.toContain('"user"."id" = $')
    expect(byIdp?.sql).toContain('"user"."idp_user_id" = $2')
    expect(byIdp?.sql).not.toContain('"user"."id" = $')
    expect(byIdp?.params).toEqual([TENANT_ID, USER_DB_ID])
  })

  it("treats an unknown subject space as no user, without querying", async () => {
    captured.rows = [{ id: USER_DB_ID }]
    expect(await resolveDbUserIdForTenant(TENANT_ID, USER_DB_ID, undefined)).toBeNull()
    expect(queries()).toEqual([])
  })
})
