import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"

const dialect = new PgDialect()
const conditions: SQL[] = []

mock.module("#db", () => ({
  db: () => ({
    update: () => ({
      set: () => ({
        where: async (condition: SQL) => {
          conditions.push(condition)
        },
      }),
    }),
  }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const { recordInteractiveSignIn } = await import("./interactive-sign-in")

const SUBJECT = "11111111-1111-4111-8111-111111111111"

function rendered(): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(conditions[0] as SQL)
}

describe("recordInteractiveSignIn", () => {
  beforeEach(() => {
    conditions.length = 0
  })

  it("writes only while the account still has the credential version the password was checked against", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: SUBJECT,
      subjectSpace: "console",
      groups: null,
      guest: null,
      at: new Date(),
      credentialVersion: 4,
    })
    const query = rendered()
    expect(query.sql).toContain('"user"."credential_version" = $')
    expect(query.params).toContain(4)
  })

  it("leaves the version out when the caller has none to compare", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: SUBJECT,
      subjectSpace: "console",
      groups: null,
      guest: null,
      at: new Date(),
    })
    expect(rendered().sql).not.toContain("credential_version")
  })

  it("stamps a console-issued sign-in on the console user id only", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: SUBJECT,
      subjectSpace: "console",
      groups: null,
      guest: null,
      at: new Date(),
    })
    const query = rendered()
    expect(query.sql).toContain('"user"."id" = $2')
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain("entra_object_id")
  })

  it("never stamps the sign-in on another user whose console id equals an IdP subject", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: SUBJECT,
      subjectSpace: "idp",
      groups: null,
      guest: null,
      at: new Date(),
    })
    const query = rendered()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
  })

  it("stamps an Entra sign-in on the Entra object id only", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: SUBJECT,
      subjectSpace: "entra",
      groups: null,
      guest: null,
      at: new Date(),
    })
    const query = rendered()
    expect(query.sql).toContain('"user"."entra_object_id" = $2')
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("idp_user_id")
  })

  it("writes nothing for a console subject that is not a console user id", async () => {
    await recordInteractiveSignIn({
      tenantId: "tenant",
      subject: "local:owner@example.com",
      subjectSpace: "console",
      groups: null,
      guest: null,
      at: new Date(),
    })
    expect(conditions).toEqual([])
  })
})
