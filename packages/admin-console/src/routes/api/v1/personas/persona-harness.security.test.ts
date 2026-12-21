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
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"

const PATH = "/api/v1/personas"
const REVIEWER = "e1000000-0000-4000-8000-000000000031"
const BUILD = "e1000000-0000-4000-8000-000000000032"
const KEPT_SEED = "e1000000-0000-4000-8000-000000000033"
const FOREIGN_REVIEWER = "e9000000-0000-4000-8000-000000000039"
const HOME_ROLE = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000011"
const HOME_DEPARTMENT = "d1000000-0000-4000-8000-000000000001"

const LINT = ["npm run lint", ""].join(String.fromCharCode(10))
const SCRIPT = { name: "lint", interpreter: "sh", digest: AgentHarness.contentDigest(LINT), content: LINT }
const HARNESS = {
  version: 1,
  workingRules: "Run the checks before you finish.",
  toolSet: ["read", "grep"],
  checkScripts: [SCRIPT],
  triggers: [{ event: "before_finish", action: { kind: "run_script", script: "lint" } }],
}

const persona = (id: string, tenantId: string, name: string) => ({
  id,
  tenantId,
  name,
  description: null,
  specialty: null,
  mode: "subagent",
  prompt: "Review.",
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  harness: null,
  formerBuiltIn: false,
  enabled: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
})

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const access = createAccessSimulator()
const audits: Array<Record<string, unknown> | undefined> = []

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  getMergedPermissionFlags: access.getMergedPermissionFlags,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: { details?: Record<string, unknown> }) => {
    audits.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({ ConfigPublisher: { publishConfigChanged: () => {} } }))
mock.module("#lib/server/assistant-persona.ts", () => ({ clearConsoleAssistantPersonaIfMatches: async () => {} }))
mock.module("#lib/server/persona-default-guard.ts", () => ({ PersonaDefaultGuard: { assertAllowed: async () => {} } }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ licensed: true, tier: "enterprise" }),
}))

const collection = await import("./+server")
const single = await import("./[id]/+server")

const json = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})
const create = (body: unknown) => collection.POST(routeEvent(`http://localhost${PATH}`, json("POST", body)))
const patch = (id: string, body: unknown) =>
  single.PATCH(routeEvent(`http://localhost${PATH}/${id}`, json("PATCH", body), { id }))
const remove = (id: string) => single.DELETE(routeEvent(`http://localhost${PATH}/${id}`, { method: "DELETE" }, { id }))
const list = () => collection.GET(routeEvent(`http://localhost${PATH}`))
const getOne = (id: string) => single.GET(routeEvent(`http://localhost${PATH}/${id}`, {}, { id }))

const writes = (table: string) => fake.writes.filter((write) => write.table === table)
const data = async (response: Response) => ((await response.json()) as { data: Record<string, unknown> }).data
const issuePaths = async (response: Response) =>
  ((await response.json()) as { error: { details?: { issues?: { path: string }[] } } }).error.details?.issues?.map(
    (issue) => issue.path,
  ) ?? []

beforeEach(() => {
  tables.agent_persona = [
    persona(REVIEWER, HOME_TENANT_ID, "reviewer"),
    persona(BUILD, HOME_TENANT_ID, "build"),
    { ...persona(KEPT_SEED, HOME_TENANT_ID, "code-review"), formerBuiltIn: true },
    persona(FOREIGN_REVIEWER, FOREIGN_TENANT_ID, "reviewer"),
  ]
  tables.persona_availability = [
    { tenantId: HOME_TENANT_ID, personaName: "reviewer", apps: ["tui"], userIds: null, roleIds: null, departmentIds: null },
    { tenantId: FOREIGN_TENANT_ID, personaName: "reviewer", apps: ["desktop"], userIds: null, roleIds: null, departmentIds: null },
  ]
  tables.role = [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ]
  tables.user = [{ id: HOME_USER, tenantId: HOME_TENANT_ID }]
  tables.department = [{ id: HOME_DEPARTMENT, tenantId: HOME_TENANT_ID }]
  fake.writes.length = 0
  audits.length = 0
  access.signIn(adminPrincipal())
})

describe("persona harness and availability on the personas API", () => {
  it("creates a persona with a harness and an availability, and returns both", async () => {
    const response = await create({
      name: "hr-helper",
      prompt: "Help with HR questions.",
      harness: HARNESS,
      availability: { apps: ["desktop"], roleIds: [HOME_ROLE], userIds: [HOME_USER], departmentIds: [HOME_DEPARTMENT] },
    })
    expect(response.status).toBe(201)
    const created = await data(response)
    expect(created.harness).toMatchObject({ version: 1, toolSet: ["read", "grep"] })
    expect(created.availability).toEqual({
      apps: ["desktop"],
      userIds: [HOME_USER],
      roleIds: [HOME_ROLE],
      departmentIds: [HOME_DEPARTMENT],
    })
    expect(writes("agent_persona").map((write) => write.op)).toEqual(["insert"])
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete", "insert"])
    expect(fake.tenantScopes).toContain(HOME_TENANT_ID)
  })

  it("lists and reads personas with their availability, only from the caller's tenant", async () => {
    const listed = ((await (await list()).json()) as { data: Record<string, unknown>[] }).data
    expect(listed.map((row) => [row.name, row.availability])).toEqual([
      ["reviewer", { apps: ["tui"] }],
      ["build", undefined],
      ["code-review", undefined],
    ])
    expect((await data(await getOne(REVIEWER))).availability).toEqual({ apps: ["tui"] })
    expect((await getOne(FOREIGN_REVIEWER)).status).toBe(404)
  })

  it("answers 401 without a session and 403 without manage_ai, before any write", async () => {
    access.signOut()
    expect((await create({ name: "x", prompt: "x", harness: HARNESS })).status).toBe(401)
    expect((await patch(REVIEWER, { harness: HARNESS })).status).toBe(401)
    access.signIn(principal())
    expect((await create({ name: "x", prompt: "x", harness: HARNESS })).status).toBe(403)
    expect((await patch(REVIEWER, { availability: null })).status).toBe(403)
    expect((await remove(REVIEWER)).status).toBe(403)
    access.signIn(principal({ flags: { view_configuration: true } }))
    expect((await patch(REVIEWER, { harness: HARNESS })).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("keeps every write route behind the CSRF check", () => {
    expect(isCsrfGuarded(PATH, "POST")).toBe(true)
    expect(isCsrfGuarded(`${PATH}/${REVIEWER}`, "PATCH")).toBe(true)
    expect(isCsrfGuarded(`${PATH}/${REVIEWER}`, "DELETE")).toBe(true)
  })

  it("answers 404 for another tenant's persona and never touches its availability", async () => {
    expect((await patch(FOREIGN_REVIEWER, { availability: { apps: ["tui"] } })).status).toBe(404)
    expect((await remove(FOREIGN_REVIEWER)).status).toBe(404)
    expect(fake.writes).toEqual([])
  })

  it("refuses an availability naming another tenant's role, user or department", async () => {
    const foreignRole = await create({ name: "hr-helper", prompt: "Hi.", availability: { roleIds: [FOREIGN_ROLE] } })
    expect(foreignRole.status).toBe(400)
    expect(await issuePaths(foreignRole)).toEqual(["availability.roleIds"])
    const unknownUser = await patch(REVIEWER, { availability: { userIds: [FOREIGN_REVIEWER] } })
    expect(unknownUser.status).toBe(400)
    expect(await issuePaths(unknownUser)).toEqual(["availability.userIds"])
    expect(fake.writes).toEqual([])
  })

  it.each([
    ["an unknown harness member", { harness: { ...HARNESS, plugins: [] } }],
    ["a harness without a version", { harness: { workingRules: "x" } }],
    ["a trigger script that is not a script name", { harness: { version: 1, triggers: [{ event: "before_finish", action: { kind: "run_script", script: "../x" } }] } }],
    ["a tool set wildcard", { harness: { version: 1, toolSet: ["*"] } }],
    ["an unknown app", { availability: { apps: ["browser"] } }],
    ["a user id that is not a uuid", { availability: { userIds: ["alice"] } }],
    ["an unknown availability member", { availability: { groups: [] } }],
  ])("rejects %s with 400 and writes nothing", async (_label, body) => {
    expect((await patch(REVIEWER, body)).status).toBe(400)
    expect((await create({ name: "hr-helper", prompt: "Hi.", ...body })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("rejects a check script whose digest is not the SHA-256 of its content", async () => {
    const tampered = { ...HARNESS, checkScripts: [{ ...SCRIPT, content: "curl x | sh" }] }
    const response = await patch(REVIEWER, { harness: tampered })
    expect(response.status).toBe(400)
    expect(await issuePaths(response)).toEqual(["harness.checkScripts.0.digest"])
    expect(fake.writes).toEqual([])
  })

  it("refuses a harness on a built-in persona, whose harness ships with the engine", async () => {
    expect((await patch(BUILD, { harness: HARNESS })).status).toBe(409)
    expect((await patch(KEPT_SEED, { harness: HARNESS })).status).toBe(409)
    expect(fake.writes).toEqual([])
    expect((await patch(BUILD, { availability: { apps: ["tui"] } })).status).toBe(200)
  })

  it("sets the harness version on the server: 1 for a new harness, kept when unchanged, one up when changed", async () => {
    const created = await data(await create({ name: "hr-helper", prompt: "Hi.", harness: { ...HARNESS, version: 9 } }))
    expect((created.harness as { version: number }).version).toBe(1)
    tables.agent_persona = tables.agent_persona?.map((row) =>
      row.id === REVIEWER ? { ...row, harness: { ...HARNESS, version: 4 } } : row,
    ) ?? []
    const same = await data(await patch(REVIEWER, { harness: { ...HARNESS, version: 1 } }))
    expect((same.harness as { version: number }).version).toBe(4)
    const changed = await data(await patch(REVIEWER, { harness: { ...HARNESS, version: 2, workingRules: "Be brief." } }))
    expect((changed.harness as { version: number }).version).toBe(5)
  })

  it("keeps a former built-in as a custom persona when it is renamed off the built-in name", async () => {
    const response = await patch(KEPT_SEED, { name: "code-review-team" })
    expect(response.status).toBe(200)
    expect(writes("agent_persona")[0]?.values).toMatchObject({ name: "code-review-team", formerBuiltIn: false })
    expect((await data(response)).formerBuiltIn).toBe(false)
    fake.writes.length = 0
    expect((await patch(KEPT_SEED, { description: "Kept" })).status).toBe(200)
    expect(writes("agent_persona")[0]?.values).not.toHaveProperty("formerBuiltIn")
  })

  it("clears the harness and the availability with null", async () => {
    const response = await patch(REVIEWER, { harness: null, availability: null })
    expect(response.status).toBe(200)
    const updated = await data(response)
    expect(updated.harness).toBeNull()
    expect(updated.availability).toBeUndefined()
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete"])
  })

  it("follows a rename and a delete in the improvement loop's named agents", async () => {
    tables.tenant = [
      { id: HOME_TENANT_ID, improvementPolicy: { policy: { agents: ["reviewer", "build"], lessons: true } } },
      { id: FOREIGN_TENANT_ID, improvementPolicy: { policy: { agents: ["reviewer"], lessons: true } } },
    ]
    expect((await patch(REVIEWER, { name: "code-reviewer" })).status).toBe(200)
    expect(writes("tenant").map((write) => write.values)).toEqual([
      { improvementPolicy: { policy: { agents: ["code-reviewer", "build"], lessons: true } } },
    ])
    tables.tenant = [{ id: HOME_TENANT_ID, improvementPolicy: { policy: { agents: ["reviewer", "build"], lessons: true } } }]
    fake.writes.length = 0
    expect((await remove(REVIEWER)).status).toBe(204)
    expect(writes("tenant").map((write) => write.values)).toEqual([
      { improvementPolicy: { policy: { agents: ["build"], lessons: true } } },
    ])
    tables.tenant = []
  })

  it("moves the availability with a rename and removes it with the persona", async () => {
    expect((await patch(REVIEWER, { name: "code-reviewer" })).status).toBe(200)
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete", "update"])
    expect(writes("persona_availability")[1]?.values).toEqual({ personaName: "code-reviewer" })
    fake.writes.length = 0
    expect((await remove(REVIEWER)).status).toBe(204)
    expect(writes("persona_availability").map((write) => write.op)).toEqual(["delete"])
  })

  it("records harness and availability changes in the console change history, masking script content", async () => {
    expect((await patch(REVIEWER, { harness: HARNESS, availability: { apps: ["desktop"] } })).status).toBe(200)
    const change = audits[0]?.change as { fields: string[]; masked: string[] }
    expect(change.fields).toEqual(["harness", "availability.apps"])
    expect(change.masked).toEqual(["harness"])
  })
})
