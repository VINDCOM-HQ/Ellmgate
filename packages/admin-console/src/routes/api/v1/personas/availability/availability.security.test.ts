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

const PATH = "/api/v1/personas/availability"
const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000011"
const HOME_DEPARTMENT = "d1000000-0000-4000-8000-000000000001"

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

const collection = await import("./+server")
const single = await import("./[name]/+server")

const put = (name: string, body: unknown) =>
  single.PUT(
    routeEvent(
      `http://localhost${PATH}/${name}`,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { name },
    ),
  )
const getOne = (name: string) => single.GET(routeEvent(`http://localhost${PATH}/${name}`, {}, { name }))
const list = () => collection.GET(routeEvent(`http://localhost${PATH}`))
const writes = () => fake.writes.filter((write) => write.table === "persona_availability")
const issuePaths = async (response: Response) =>
  ((await response.json()) as { error: { details?: { issues?: { path: string }[] } } }).error.details?.issues?.map(
    (issue) => issue.path,
  ) ?? []

beforeEach(() => {
  tables.agent_persona = [{ id: "e1000000-0000-4000-8000-000000000031", tenantId: HOME_TENANT_ID, name: "reviewer" }]
  tables.persona_availability = [
    { tenantId: HOME_TENANT_ID, personaName: "spec", apps: ["tui"], userIds: null, roleIds: null, departmentIds: null },
    { tenantId: FOREIGN_TENANT_ID, personaName: "code-review", apps: ["desktop"], userIds: null, roleIds: null, departmentIds: null },
  ]
  tables.role = [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.user = [{ id: HOME_USER, tenantId: HOME_TENANT_ID }]
  tables.department = [{ id: HOME_DEPARTMENT, tenantId: HOME_TENANT_ID }]
  fake.writes.length = 0
  audits.length = 0
  published.length = 0
  access.signIn(adminPrincipal())
})

describe("availability of built-in agents by name", () => {
  it("sets where a built-in without a persona row is available, inside the caller's tenant", async () => {
    const availability = { apps: ["desktop"], roleIds: [HOME_ROLE], userIds: [HOME_USER], departmentIds: [HOME_DEPARTMENT] }
    const response = await put("code-review", { availability })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: unknown }).data).toEqual({ name: "code-review", availability })
    expect(writes().map((write) => write.op)).toEqual(["delete", "insert"])
    expect(writes()[1]?.values).toMatchObject({ tenantId: HOME_TENANT_ID, personaName: "code-review", apps: ["desktop"] })
    expect(fake.tenantScopes).toContain(HOME_TENANT_ID)
    expect(published).toEqual(["personas"])
  })

  it("clears the availability with null, which offers the built-in everywhere again", async () => {
    const response = await put("spec", { availability: null })
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: unknown }).data).toEqual({ name: "spec", availability: null })
    expect(writes().map((write) => write.op)).toEqual(["delete"])
  })

  it("lists and reads only the caller's tenant rows (foreign-tenant negative control)", async () => {
    const listed = ((await (await list()).json()) as { data: unknown }).data
    expect(listed).toEqual([{ name: "spec", availability: { apps: ["tui"] } }])
    expect(((await (await getOne("code-review")).json()) as { data: unknown }).data).toEqual({
      name: "code-review",
      availability: null,
    })
  })

  it("answers 401 without a session and 403 without manage_ai, before any write", async () => {
    access.signOut()
    expect((await put("spec", { availability: null })).status).toBe(401)
    expect((await list()).status).toBe(401)
    expect((await getOne("spec")).status).toBe(401)
    access.signIn(principal())
    expect((await put("spec", { availability: null })).status).toBe(403)
    expect((await list()).status).toBe(403)
    access.signIn(principal({ flags: { view_configuration: true } }))
    expect((await put("spec", { availability: { apps: ["tui"] } })).status).toBe(403)
    expect((await list()).status).toBe(200)
    expect(fake.writes).toEqual([])
  })

  it("keeps the write route behind the CSRF check", () => {
    expect(isCsrfGuarded(`${PATH}/spec`, "PUT")).toBe(true)
  })

  it("refuses a role, user or department from another tenant", async () => {
    const response = await put("spec", { availability: { roleIds: [FOREIGN_ROLE] } })
    expect(response.status).toBe(400)
    expect(await issuePaths(response)).toEqual(["availability.roleIds"])
    expect(fake.writes).toEqual([])
  })

  it("answers 404 for a name that is not an engine built-in, so custom personas keep their own route", async () => {
    expect((await put("reviewer", { availability: null })).status).toBe(404)
    expect((await put("ghost", { availability: null })).status).toBe(404)
    expect((await getOne("reviewer")).status).toBe(404)
    expect(fake.writes).toEqual([])
  })

  it("refuses with 409 while a kept custom copy uses the former built-in's name, which has its own page", async () => {
    tables.agent_persona = [
      ...(tables.agent_persona ?? []),
      { id: "e1000000-0000-4000-8000-000000000033", tenantId: HOME_TENANT_ID, name: "code-review" },
    ]
    expect((await put("code-review", { availability: { apps: ["tui"] } })).status).toBe(409)
    expect(fake.writes).toEqual([])
    tables.agent_persona = [{ id: "e9000000-0000-4000-8000-000000000039", tenantId: FOREIGN_TENANT_ID, name: "code-review" }]
    expect((await put("code-review", { availability: null })).status).toBe(200)
  })

  it.each([
    ["a name that is not an agent name", "Code Review", { availability: null }],
    ["a path in the name", "..%2Fetc", { availability: null }],
    ["an unknown app", "spec", { availability: { apps: ["browser"] } }],
    ["a user id that is not a uuid", "spec", { availability: { userIds: ["alice"] } }],
    ["an unknown member", "spec", { availability: { groups: [] } }],
    ["a missing availability", "spec", {}],
    ["an extra top-level member", "spec", { availability: null, harness: {} }],
  ])("rejects %s with 400 and writes nothing", async (_label, name, body) => {
    expect((await put(name, body)).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("records the change in the console change history with the availability fields", async () => {
    expect((await put("spec", { availability: { apps: ["desktop"] } })).status).toBe(200)
    const change = audits[0]?.change as { fields: string[]; masked: string[] }
    expect(change.fields).toEqual(["apps"])
    expect(change.masked).toEqual([])
  })
})
