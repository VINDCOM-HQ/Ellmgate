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

const { findBootstrapCaller } = await import("./bootstrap-caller")

const TENANT = "b0000000-0000-4000-8000-000000000001"
const CONSOLE_USER = "b0000000-0000-4000-8000-0000000000c1"

function compiled(): { sql: string; params: unknown[] } {
  if (!captured.condition) throw new Error("no condition captured")
  return dialect.sqlToQuery(captured.condition)
}

describe("findBootstrapCaller", () => {
  beforeEach(() => {
    captured.condition = undefined
    captured.rows = []
  })

  it("matches a console-issued subject on the console user id only", async () => {
    captured.rows = [{ id: CONSOLE_USER }]
    expect(await findBootstrapCaller(TENANT, CONSOLE_USER, "console")).toEqual({ id: CONSOLE_USER })
    const query = compiled()
    expect(query.sql).toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.sql).not.toContain(" or ")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("matches an Entra subject on the Entra object id only", async () => {
    await findBootstrapCaller(TENANT, CONSOLE_USER, "entra")
    const query = compiled()
    expect(query.sql).toContain('"user"."entra_object_id" = $')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("matches any other identity provider subject on the IdP user id only", async () => {
    await findBootstrapCaller(TENANT, "00u1okta-subject", "idp")
    const query = compiled()
    expect(query.sql).toContain('"user"."idp_user_id" = $')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, "00u1okta-subject"])
  })

  it("never resolves an IdP subject shaped like a UUID to the console user with that id", async () => {
    await findBootstrapCaller(TENANT, CONSOLE_USER, "idp")
    expect(compiled().sql).not.toContain('"user"."id" = $')
  })

  it("finds no caller for a console subject that is not a UUID, without querying", async () => {
    expect(await findBootstrapCaller(TENANT, "00u1okta-subject", "console")).toBeUndefined()
    expect(captured.condition).toBeUndefined()
  })

  it("refuses a caller whose subject space is unknown", async () => {
    const refused = await findBootstrapCaller(TENANT, CONSOLE_USER, undefined).then(
      () => null,
      (error: { status?: number }) => error.status,
    )
    expect(refused).toBe(401)
    expect(captured.condition).toBeUndefined()
  })
})

describe("provisionBootstrapCaller", () => {
  it("gives a newly provisioned identity provider user the department its groups map to", async () => {
    const assigned: unknown[] = []
    const { provisionCallerWith } = await import("./bootstrap-caller")
    const user = await provisionCallerWith(
      TENANT,
      { subject: "00u1okta-subject", email: "member@idp.example", groups: ["finance", "staff"] },
      {
        provision: async (_tenantId, caller) => ({ id: CONSOLE_USER, idpUserId: caller.subject }),
        departmentFor: async (_tenantId, groups) => (groups.includes("finance") ? "d-finance" : null),
        assign: async (input) => {
          assigned.push(input)
        },
      },
    )
    expect(user).toEqual({ id: CONSOLE_USER, idpUserId: "00u1okta-subject" })
    expect(assigned).toEqual([
      { tenantId: TENANT, userId: CONSOLE_USER, departmentId: "d-finance", source: "idp_rule" },
    ])
  })

  it("assigns nothing when no rule matches or the token carries no groups", async () => {
    const assigned: unknown[] = []
    const { provisionCallerWith } = await import("./bootstrap-caller")
    const deps = {
      provision: async () => ({ id: CONSOLE_USER, idpUserId: "s" }),
      departmentFor: async () => null,
      assign: async (input: unknown) => {
        assigned.push(input)
      },
    }
    await provisionCallerWith(TENANT, { subject: "s", email: "s@idp.example", groups: ["none"] }, deps)
    await provisionCallerWith(TENANT, { subject: "s", email: "s@idp.example", groups: [] }, deps)
    expect(assigned).toEqual([])
  })
})
