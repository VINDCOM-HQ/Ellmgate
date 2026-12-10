import { beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import type { SubjectSpace } from "./subject-space"
import * as actualDb from "#db"
import * as actualAutoProvision from "#lib/server/auto-provision.ts"
import * as actualIdentityProviders from "#lib/server/identity-provider-store.ts"

const dialect = new PgDialect()
const captured: { conditions: SQL[]; rows: unknown[] } = { conditions: [], rows: [] }
const sso: { provider: string | undefined } = { provider: undefined }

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

mock.module("#db", () => ({ ...actualDb, db: () => ({ select: () => chain() }) }))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  ...actualIdentityProviders,
  IdentityProviderStore: {
    ...actualIdentityProviders.IdentityProviderStore,
    ssoEnv: () => ({ SSO_PROVIDER: sso.provider }),
  },
}))
mock.module("#lib/server/auto-provision.ts", () => ({ ...actualAutoProvision, ensureUser: async () => undefined }))

const { tenantUserIdForSubject } = await import("./subject-user")
const { findTenantUserIdForSubject } = await import("./agents-md/caller")
const { resolveOwner } = await import("./disaster-recovery/owner")
const { userMemoryOwnerId } = await import("./user-memory-owner")
const { resolveObserverUserId } = await import("./mcp-discovery-store")
const { resolvePrincipalForGateway } = await import("./gateway-principal")
const { createConsoleExtensionsHost } = await import("./enterprise/hosts/console-extensions-host")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const OTHER_USERS_CONSOLE_ID = "d1000000-0000-4000-8000-0000000000c1"
const LOCAL_ISSUER = "http://console.test"

function queries(): { sql: string; params: unknown[] }[] {
  return captured.conditions.map((condition) => dialect.sqlToQuery(condition))
}

function only(): { sql: string; params: unknown[] } {
  const [query, ...rest] = queries()
  if (!query || rest.length > 0) throw new Error(`expected one query, got ${queries().length}`)
  return query
}

function caller(subjectSpace: SubjectSpace | undefined, userId = OTHER_USERS_CONSOLE_ID) {
  return { tenantId: TENANT, userId, email: "caller@example.test", ...(subjectSpace ? { subjectSpace } : {}) }
}

function expectOnlyColumn(query: { sql: string }, column: "id" | "idp_user_id" | "entra_object_id"): void {
  expect(query.sql).toContain('"user"."tenant_id" = $1')
  expect(query.sql).toContain(`"user"."${column}" = $2`)
  for (const other of ["id", "idp_user_id", "entra_object_id"].filter((name) => name !== column)) {
    expect(query.sql).not.toContain(`"user"."${other}" = $`)
  }
}

const SITES: ReadonlyArray<{
  readonly name: string
  readonly run: (input: ReturnType<typeof caller>) => Promise<unknown>
}> = [
  { name: "the shared subject lookup", run: (input) => tenantUserIdForSubject(input) },
  {
    name: "the AGENTS.md caller lookup",
    run: (input) => findTenantUserIdForSubject(input.tenantId, input.userId, input.subjectSpace),
  },
  { name: "the disaster recovery owner lookup", run: (input) => resolveOwner(input) },
  { name: "the user memory owner lookup", run: (input) => userMemoryOwnerId(input) },
]

beforeEach(() => {
  captured.conditions = []
  captured.rows = []
  sso.provider = undefined
})

describe("subject lookups match the caller's own subject space", () => {
  for (const site of SITES) {
    it(`${site.name} never resolves an IdP subject equal to another user's console id to that user`, async () => {
      await site.run(caller("idp"))
      expectOnlyColumn(only(), "idp_user_id")
      expect(only().params).toEqual([TENANT, OTHER_USERS_CONSOLE_ID])
    })

    it(`${site.name} matches an Entra caller on the Entra object id only`, async () => {
      await site.run(caller("entra"))
      expectOnlyColumn(only(), "entra_object_id")
    })

    it(`${site.name} matches a console-issued caller on the console user id only`, async () => {
      await site.run(caller("console"))
      expectOnlyColumn(only(), "id")
    })

    it(`${site.name} treats a caller with an unknown subject space as unknown, without querying`, async () => {
      captured.rows = [{ id: OTHER_USERS_CONSOLE_ID, isOwner: true, enabled: true, email: "x", authSource: "local" }]
      expect(await site.run(caller(undefined))).toBeNull()
      expect(queries()).toEqual([])
    })
  }

  it("the disaster recovery owner lookup still refuses a disabled owner", async () => {
    captured.rows = [
      { id: OTHER_USERS_CONSOLE_ID, email: "o@example.test", authSource: "local", isOwner: true, enabled: false },
    ]
    expect(await resolveOwner(caller("console"))).toBeNull()
  })

  it("the MCP observer lookup matches the subject in its space or the caller's email, never another space", async () => {
    await resolveObserverUserId(caller("idp"))
    const query = only()
    expect(query.sql).toContain('"user"."idp_user_id" = $2')
    expect(query.sql).toContain("lower(")
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).not.toContain("entra_object_id")
  })

  it("the MCP observer lookup with an unknown subject space falls back to the email alone", async () => {
    await resolveObserverUserId(caller(undefined))
    const query = only()
    expect(query.sql).not.toContain("idp_user_id")
    expect(query.sql).not.toContain('"user"."id" = $')
    expect(query.sql).toContain("lower(")
  })

  it("the MCP observer lookup with no subject space and no email resolves nobody, without querying", async () => {
    expect(await resolveObserverUserId({ tenantId: TENANT, userId: OTHER_USERS_CONSOLE_ID, email: "" })).toBeNull()
    expect(queries()).toEqual([])
  })
})

describe("gateway principal resolution for an external issuer", () => {
  const input = {
    issuer: "https://idp.example.test",
    tenantId: TENANT,
    subject: OTHER_USERS_CONSOLE_ID,
    groups: [],
    allowJitProvisioning: false,
  }

  it("matches the configured IdP's column only, so a subject equal to another user's console id never picks that user", async () => {
    captured.rows = []
    await expect(resolvePrincipalForGateway(input, { localIssuer: LOCAL_ISSUER })).rejects.toMatchObject({
      status: 404,
    })
    expectOnlyColumn(only(), "idp_user_id")
  })

  it("matches an Entra deployment's subjects on the Entra object id only", async () => {
    sso.provider = "entra"
    captured.rows = [{ id: "u1", enabled: true }]
    const resolved = await resolvePrincipalForGateway(input, { localIssuer: LOCAL_ISSUER })
    expect(resolved.userId).toBe("u1")
    expectOnlyColumn(only(), "entra_object_id")
  })
})

describe("Enterprise extension subject candidates", () => {
  const host = createConsoleExtensionsHost()

  it("answers a directory id with that console user alone, even when another user's IdP subject equals it", async () => {
    captured.rows = [{ id: OTHER_USERS_CONSOLE_ID, idpUserId: null, entraObjectId: null, enabled: true }]
    const candidates = await host.findSubjectCandidates({
      tenantId: TENANT,
      externalSubjectId: OTHER_USERS_CONSOLE_ID,
      matchDirectoryId: true,
      limit: 2,
    })
    expect(candidates.map((candidate) => candidate.id)).toEqual([OTHER_USERS_CONSOLE_ID])
    expectOnlyColumn(only(), "id")
  })

  it("falls back to the configured IdP's column alone when no console user has that id", async () => {
    captured.rows = []
    await host.findSubjectCandidates({
      tenantId: TENANT,
      externalSubjectId: OTHER_USERS_CONSOLE_ID,
      matchDirectoryId: true,
      limit: 2,
    })
    const [byId, byIdp] = queries()
    if (!byId || !byIdp) throw new Error("expected two lookups")
    expectOnlyColumn(byId, "id")
    expectOnlyColumn(byIdp, "idp_user_id")
  })

  it("never matches the console id column for a subject that is not a directory id", async () => {
    sso.provider = "entra"
    await host.findSubjectCandidates({
      tenantId: TENANT,
      externalSubjectId: "not-a-directory-id",
      matchDirectoryId: false,
      limit: 2,
    })
    expectOnlyColumn(only(), "entra_object_id")
  })
})
