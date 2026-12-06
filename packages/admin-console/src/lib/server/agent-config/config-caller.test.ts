import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import { getTableName, type SQL, type Table } from "drizzle-orm"

const dialect = new PgDialect()
const TENANT = "a1000000-0000-4000-8000-000000000001"
const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"

const state: { userConditions: SQL[]; userRows: unknown[] } = { userConditions: [], userRows: [] }

function selectFrom(table: Table) {
  const name = getTableName(table)
  const rows = (): unknown[] => {
    if (name === "user") return state.userRows
    if (name === "tenant") return [{ id: TENANT }]
    return []
  }
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows()).then(resolve),
  }
  node.where = (condition: SQL) => {
    if (name === "user") state.userConditions.push(condition)
    return node
  }
  node.limit = () => node
  return node
}

mock.module("#db", () => ({ db: () => ({ select: () => ({ from: selectFrom }) }) }))
mock.module("#lib/server/license-features.ts", () => ({ getEffectiveLicenseContext: async () => ({ tier: "community" }) }))
mock.module("#lib/server/subject-role-resolution.ts", () => ({ matchRolesForTenantSubject: async () => [] }))
mock.module("#lib/server/agents-md/caller.ts", () => ({ resolveAgentsMdForCaller: async () => null }))
mock.module("./managed-config-builder", () => ({ computeAgentConfigEtag: async () => "etag" }))

const { resolveConfigCaller } = await import("./config-caller")

type Space = "console" | "entra" | "idp" | undefined

function auth(userId: string, subjectSpace: Space) {
  return {
    tenantId: TENANT,
    userId,
    email: "member@example.test",
    roles: [],
    session: null,
    ...(subjectSpace === undefined ? {} : { subjectSpace }),
  }
}

function userQuery(): { sql: string; params: unknown[] } {
  const condition = state.userConditions[0]
  if (!condition) throw new Error("no user lookup captured")
  return dialect.sqlToQuery(condition)
}

describe("resolveConfigCaller", () => {
  beforeEach(() => {
    state.userConditions = []
    state.userRows = []
  })

  it("finds a console-issued caller by the console user id only", async () => {
    state.userRows = [{ id: CONSOLE_USER, idpUserId: "local:member@example.test" }]
    const resolved = await resolveConfigCaller(auth(CONSOLE_USER, "console"))
    expect(resolved?.user).toEqual({ id: CONSOLE_USER, idpUserId: "local:member@example.test" })
    const query = userQuery()
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("never looks up an IdP subject that equals another user's console id by that console id", async () => {
    await resolveConfigCaller(auth(CONSOLE_USER, "idp"))
    const query = userQuery()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
  })

  it("looks up an Entra subject by the Entra object id only", async () => {
    await resolveConfigCaller(auth(CONSOLE_USER, "entra"))
    const query = userQuery()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
  })

  it("resolves no user row for a caller whose subject space is unknown", async () => {
    state.userRows = [{ id: CONSOLE_USER, idpUserId: "local:member@example.test" }]
    const resolved = await resolveConfigCaller(auth(CONSOLE_USER, undefined))
    expect(resolved?.user).toBeUndefined()
    expect(state.userConditions).toEqual([])
  })
})
