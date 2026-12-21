import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { isCsrfGuarded } from "#lib/server/session-route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"

const PATH = "/api/v1/personas/improvement-policy"
const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000011"
const FOREIGN_USER = "b9000000-0000-4000-8000-000000000019"

const STORED = { policy: { agents: ["build"], lessons: false } }

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const access = createAccessSimulator()
const audits: Array<Record<string, unknown> | undefined> = []
const published: string[] = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: { details?: Record<string, unknown> }) => {
    audits.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: (_tenantId: string, source: string) => published.push(source) },
}))

const route = await import("./+server")

const put = (body: unknown) =>
  route.PUT(
    routeEvent(`http://localhost${PATH}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
const get = () => route.GET(routeEvent(`http://localhost${PATH}`))
const tenantWrites = () => fake.writes.filter((write) => write.table === "tenant")
const issuePaths = async (response: Response) =>
  ((await response.json()) as { error: { details?: { issues?: { path: string }[] } } }).error.details?.issues?.map(
    (issue) => issue.path,
  ) ?? []

beforeEach(() => {
  tables.tenant = [
    { id: HOME_TENANT_ID, improvementPolicy: STORED },
    { id: FOREIGN_TENANT_ID, improvementPolicy: { policy: { agents: "all", lessons: true } } },
  ]
  tables.agent_persona = [
    { id: "e1000000-0000-4000-8000-000000000031", tenantId: HOME_TENANT_ID, name: "hr-helper" },
    { id: "e9000000-0000-4000-8000-000000000039", tenantId: FOREIGN_TENANT_ID, name: "foreign-helper" },
  ]
  tables.role = [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.user = [
    { id: HOME_USER, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_USER, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.department = []
  fake.writes.length = 0
  audits.length = 0
  published.length = 0
  access.signIn(adminPrincipal())
})

describe("improvement loop targeting", () => {
  it("reads the caller's tenant policy only (foreign-tenant negative control)", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: unknown }).data).toEqual(STORED)
  })

  it("stores a policy for selected agents and an audience, and publishes the tenant config", async () => {
    const improvementPolicy = {
      policy: { agents: ["build", "code-review", "hr-helper"], lessons: true },
      audience: { roleIds: [HOME_ROLE], userIds: [HOME_USER] },
    }
    const response = await put({ improvementPolicy })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: unknown }).data).toEqual(improvementPolicy)
    expect(tenantWrites()).toHaveLength(1)
    expect(tenantWrites()[0]?.values).toEqual({ improvementPolicy })
    expect(published).toEqual(["tenant"])
  })

  it("turns the loop off everywhere with null", async () => {
    const response = await put({ improvementPolicy: null })
    expect(response.status).toBe(200)
    expect(tenantWrites()[0]?.values).toEqual({ improvementPolicy: null })
  })

  it("answers 401 without a session and 403 without manage_ai, before any write", async () => {
    access.signOut()
    expect((await get()).status).toBe(401)
    expect((await put({ improvementPolicy: null })).status).toBe(401)
    access.signIn(principal())
    expect((await put({ improvementPolicy: null })).status).toBe(403)
    access.signIn(principal({ flags: { view_configuration: true } }))
    expect((await put({ improvementPolicy: STORED })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("keeps the write route behind the CSRF check", () => {
    expect(isCsrfGuarded(PATH, "PUT")).toBe(true)
  })

  it("refuses an audience naming another tenant's role or user", async () => {
    const role = await put({ improvementPolicy: { ...STORED, audience: { roleIds: [FOREIGN_ROLE] } } })
    expect(role.status).toBe(400)
    expect(await issuePaths(role)).toEqual(["improvementPolicy.audience.roleIds"])
    const user = await put({ improvementPolicy: { ...STORED, audience: { userIds: [FOREIGN_USER] } } })
    expect(await issuePaths(user)).toEqual(["improvementPolicy.audience.userIds"])
    expect(fake.writes).toEqual([])
  })

  it("refuses an agent that is neither a built-in nor one of the tenant's personas", async () => {
    const foreign = await put({ improvementPolicy: { policy: { agents: ["foreign-helper"], lessons: false } } })
    expect(foreign.status).toBe(400)
    expect(await issuePaths(foreign)).toEqual(["improvementPolicy.policy.agents.0"])
    expect(fake.writes).toEqual([])
  })

  it.each([
    ["a missing policy", { improvementPolicy: { audience: {} } }],
    ["an agents value that is not all or a list", { improvementPolicy: { policy: { agents: "some", lessons: false } } }],
    ["a bad agent name", { improvementPolicy: { policy: { agents: ["Build!"], lessons: false } } }],
    ["lessons that are not a boolean", { improvementPolicy: { policy: { agents: "all", lessons: "yes" } } }],
    ["an unknown member", { improvementPolicy: { ...STORED, spend: 10 } }],
    ["apps in the audience", { improvementPolicy: { ...STORED, audience: { apps: ["tui"] } } }],
    ["a user id that is not a uuid", { improvementPolicy: { ...STORED, audience: { userIds: ["alice"] } } }],
    ["a missing body member", {}],
  ])("rejects %s with 400 and writes nothing", async (_label, body) => {
    expect((await put(body)).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("records the change in the console change history", async () => {
    expect((await put({ improvementPolicy: { policy: { agents: "all", lessons: true } } })).status).toBe(200)
    const change = audits[0]?.change as { fields: string[]; masked: string[] }
    expect(change.fields).toEqual(["policy.agents", "policy.lessons"])
    expect(change.masked).toEqual([])
  })
})
