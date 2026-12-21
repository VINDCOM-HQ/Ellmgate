import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const dialect = new PgDialect()
const captured: { condition?: SQL; rows: unknown[]; failure: Error | null } = { rows: [], failure: null }

function chain() {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      (captured.failure ? Promise.reject(captured.failure) : Promise.resolve(captured.rows)).then(resolve, reject),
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
  it("applies the department rules to a provisioned identity provider user through applyIdpDepartmentRules", async () => {
    const applied: unknown[] = []
    const { provisionCallerWith } = await import("./bootstrap-caller")
    const user = await provisionCallerWith(
      TENANT,
      { subject: "00u1okta-subject", email: "member@idp.example", groups: ["finance", "staff"] },
      {
        provision: async (_tenantId, caller) => ({ id: CONSOLE_USER, idpUserId: caller.subject }),
        applyRules: async (input) => {
          applied.push(input)
          return "assigned"
        },
      },
    )
    expect(user).toEqual({ id: CONSOLE_USER, idpUserId: "00u1okta-subject" })
    expect(applied).toEqual([{ tenantId: TENANT, userId: CONSOLE_USER, groupIds: ["finance", "staff"] }])
  })

  it("applies no rules when the token carries no groups", async () => {
    const applied: unknown[] = []
    const { provisionCallerWith } = await import("./bootstrap-caller")
    await provisionCallerWith(
      TENANT,
      { subject: "s", email: "s@idp.example", groups: [] },
      {
        provision: async () => ({ id: CONSOLE_USER, idpUserId: "s" }),
        applyRules: async (input) => {
          applied.push(input)
          return "no_rule"
        },
      },
    )
    expect(applied).toEqual([])
  })

  it("still returns the provisioned user when the department rule lookup fails", async () => {
    const { provisionCallerWith } = await import("./bootstrap-caller")
    const { applyIdpDepartmentRules } = await import("#lib/server/department-utils.ts")
    captured.failure = new Error("database unavailable")
    try {
      const user = await provisionCallerWith(
        TENANT,
        { subject: "s", email: "s@idp.example", groups: ["finance"] },
        { provision: async () => ({ id: CONSOLE_USER, idpUserId: "s" }), applyRules: applyIdpDepartmentRules },
      )
      expect(user).toEqual({ id: CONSOLE_USER, idpUserId: "s" })
    } finally {
      captured.failure = null
    }
  })
})
