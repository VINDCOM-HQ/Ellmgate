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

const { resolveAdminActor } = await import("./admin-actor")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const LOCAL_OWNER = "d1000000-0000-4000-8000-0000000000c1"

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

const OWNER_ROW = { id: LOCAL_OWNER, email: "owner@example.com", authSource: "local", isOwner: true }
const UNKNOWN_ACTOR = {
  userUuid: null,
  auditId: "00000000-0000-0000-0000-000000000000",
  email: "owner@example.com",
  authSource: null,
  isOwner: false,
}

function compiled(): { sql: string; params: unknown[] } {
  if (!captured.condition) throw new Error("no condition captured")
  return dialect.sqlToQuery(captured.condition)
}

describe("resolveAdminActor", () => {
  beforeEach(() => {
    captured.condition = undefined
    captured.rows = []
  })

  it("resolves an app-token owner whose subject is the console user id on the console id only", async () => {
    captured.rows = [OWNER_ROW]
    expect(await resolveAdminActor(auth(LOCAL_OWNER, "console"))).toEqual({
      userUuid: LOCAL_OWNER,
      auditId: LOCAL_OWNER,
      email: "owner@example.com",
      authSource: "local",
      isOwner: true,
    })
    const query = compiled()
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, LOCAL_OWNER])
  })

  it("never resolves an IdP subject that equals the owner's console id to the owner", async () => {
    await resolveAdminActor(auth(LOCAL_OWNER, "idp"))
    const query = compiled()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
  })

  it("never resolves an Entra subject that equals the owner's console id to the owner", async () => {
    await resolveAdminActor(auth(LOCAL_OWNER, "entra"))
    const query = compiled()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
  })

  it("treats a caller whose subject space is unknown as the system actor and never as owner", async () => {
    captured.rows = [OWNER_ROW]
    expect(await resolveAdminActor(auth(LOCAL_OWNER, undefined))).toEqual(UNKNOWN_ACTOR)
    expect(captured.condition).toBeUndefined()
  })

  it("records an unknown caller against the system actor, never the tenant id, and never as owner", async () => {
    expect(await resolveAdminActor(auth("okta-subject-1", "idp"))).toEqual(UNKNOWN_ACTOR)
  })
})
