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

const { CredentialStateStore } = await import("./credential-state-store")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"
const STATE = { credentialVersion: 3, tokensValidAfter: null, enabled: true }

function compiled(): { sql: string; params: unknown[] } {
  if (!captured.condition) throw new Error("no condition captured")
  return dialect.sqlToQuery(captured.condition)
}

describe("CredentialStateStore.read", () => {
  beforeEach(() => {
    captured.condition = undefined
    captured.rows = []
  })

  it("reads a console-issued subject's credential state by the console user id only", async () => {
    captured.rows = [STATE]
    expect(await CredentialStateStore.read(TENANT, CONSOLE_USER, "console")).toEqual(STATE)
    const query = compiled()
    expect(query.sql).toContain('"user"."tenant_id" = $1')
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
    expect(query.params).toEqual([TENANT, CONSOLE_USER])
  })

  it("never reads another user's credential state for an IdP subject that equals their console id", async () => {
    await CredentialStateStore.read(TENANT, CONSOLE_USER, "idp")
    const query = compiled()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
  })

  it("never reads another user's credential state for an Entra subject that equals their console id", async () => {
    await CredentialStateStore.read(TENANT, CONSOLE_USER, "entra")
    const query = compiled()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
  })

  it("finds no state for a console subject that is not a UUID, without querying", async () => {
    expect(await CredentialStateStore.read(TENANT, "local:owner@example.com", "console")).toBeNull()
    expect(captured.condition).toBeUndefined()
  })

  it("refuses a subject whose space is unknown, without querying", async () => {
    const refused = await CredentialStateStore.read(TENANT, CONSOLE_USER, undefined).then(
      () => null,
      (error: { status?: number }) => error.status,
    )
    expect(refused).toBe(401)
    expect(captured.condition).toBeUndefined()
  })
})
