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

const { resolveActorUserId } = await import("./actor-user")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const LOCAL_USER = "d1000000-0000-4000-8000-0000000000c1"

type Space = "console" | "entra" | "idp" | undefined

function auth(userId: string, subjectSpace: Space) {
  return {
    tenantId: TENANT,
    userId,
    email: "owner@example.com",
    roles: [],
    session: null,
    ...(subjectSpace === undefined ? {} : { subjectSpace }),
  }
}

function compiled(): { sql: string; params: unknown[] } {
  if (!captured.condition) throw new Error("no condition captured")
  return dialect.sqlToQuery(captured.condition)
}

describe("resolveActorUserId", () => {
  beforeEach(() => {
    captured.condition = undefined
    captured.rows = []
  })

  it("matches an app-token caller whose subject is the console user id on the console id only", async () => {
    captured.rows = [{ id: LOCAL_USER }]
    expect(await resolveActorUserId(auth(LOCAL_USER, "console"))).toBe(LOCAL_USER)
    const query = compiled()
    expect(query.sql).toContain('"user"."tenant_id" = $1')
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, LOCAL_USER])
  })

  it("never resolves an IdP subject that equals another user's console id to that console user", async () => {
    await resolveActorUserId(auth(LOCAL_USER, "idp"))
    const query = compiled()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.params).toEqual([TENANT, LOCAL_USER])
  })

  it("matches an Entra caller on the Entra object id only", async () => {
    await resolveActorUserId(auth(LOCAL_USER, "entra"))
    const query = compiled()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
  })

  it("treats a caller whose subject space is unknown as having no console user, without querying", async () => {
    captured.rows = [{ id: LOCAL_USER }]
    expect(await resolveActorUserId(auth(LOCAL_USER, undefined))).toBeNull()
    expect(captured.condition).toBeUndefined()
  })

  it("answers null when the caller has no console user in this tenant", async () => {
    expect(await resolveActorUserId(auth("okta-subject-1", "idp"))).toBeNull()
  })
})
