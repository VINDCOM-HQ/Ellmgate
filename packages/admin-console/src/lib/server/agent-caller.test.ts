import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const dialect = new PgDialect()
const captured: { condition?: SQL; rows: unknown[] } = { rows: [] }

function chain() {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(captured.rows).then(resolve),
  }
  node.from = () => node
  node.limit = () => node
  node.where = (condition: SQL) => {
    captured.condition = condition
    return node
  }
  return node
}

mock.module("#db", () => ({ db: () => ({ select: () => chain() }) }))

const { findAgentCallerUser } = await import("./agent-caller")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"

function compiled(): { sql: string; params: unknown[] } {
  if (!captured.condition) throw new Error("no condition captured")
  return dialect.sqlToQuery(captured.condition)
}

describe("findAgentCallerUser", () => {
  beforeEach(() => {
    captured.condition = undefined
    captured.rows = []
  })

  it("matches a console-issued subject on the console user id only, within the tenant", async () => {
    captured.rows = [{ id: CONSOLE_USER }]
    expect(await findAgentCallerUser(TENANT, CONSOLE_USER, "console")).toEqual({ id: CONSOLE_USER })
    const query = compiled()
    expect(query.sql).toContain('"user"."tenant_id" = $1')
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.sql).not.toContain(" or ")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("never resolves an IdP subject that equals another user's console id to that console user", async () => {
    await findAgentCallerUser(TENANT, CONSOLE_USER, "idp")
    const query = compiled()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("never resolves an Entra subject that equals another user's console id to that console user", async () => {
    await findAgentCallerUser(TENANT, CONSOLE_USER, "entra")
    const query = compiled()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
  })

  it("finds no caller for a console subject that is not a UUID, without querying", async () => {
    expect(await findAgentCallerUser(TENANT, "okta-subject-1", "console")).toBeUndefined()
    expect(captured.condition).toBeUndefined()
  })

  it("refuses a caller whose subject space is unknown, without querying", async () => {
    const refused = await findAgentCallerUser(TENANT, CONSOLE_USER, undefined).then(
      () => null,
      (error: { status?: number }) => error.status,
    )
    expect(refused).toBe(401)
    expect(captured.condition).toBeUndefined()
  })
})
