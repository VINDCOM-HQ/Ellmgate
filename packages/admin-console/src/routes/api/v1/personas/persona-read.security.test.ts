import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import type { PersonaAvailability } from "#lib/server/agent-config/persona-availability.ts"

const PATH = "/api/v1/personas"
const OPEN = "e1000000-0000-4000-8000-000000000041"
const TEAM_ONLY = "e1000000-0000-4000-8000-000000000042"
const OTHER_TEAM = "e1000000-0000-4000-8000-000000000043"
const SWITCHED_OFF = "e1000000-0000-4000-8000-000000000044"
const FOREIGN_OPEN = "e9000000-0000-4000-8000-000000000049"
const MEMBER_ROLE = "c1000000-0000-4000-8000-000000000041"
const OTHER_ROLE = "c1000000-0000-4000-8000-000000000042"

const SCRIPT_BODY = ["npm run secret-lint", ""].join(String.fromCharCode(10))
const HARNESS = {
  version: 1,
  workingRules: "Internal working rules.",
  checkScripts: [
    { name: "lint", interpreter: "sh", digest: AgentHarness.contentDigest(SCRIPT_BODY), content: SCRIPT_BODY },
  ],
  triggers: [{ event: "before_finish", action: { kind: "run_script", script: "lint" } }],
}

const persona = (id: string, tenantId: string, name: string, enabled = true) => ({
  id,
  tenantId,
  name,
  description: null,
  specialty: null,
  mode: "subagent",
  prompt: "Help.",
  color: null,
  hidden: false,
  modelStrategy: "inherit",
  model: null,
  routingRules: [],
  permission: {},
  harness: HARNESS,
  formerBuiltIn: false,
  enabled,
  createdAt: new Date("2026-01-01T00:00:00Z"),
})

const availability = (tenantId: string, personaName: string, roleIds: string[]) => ({
  tenantId,
  personaName,
  apps: null,
  userIds: null,
  roleIds,
  departmentIds: null,
})

const tables: Record<string, Record<string, unknown>[]> = {}
const fake = createFakeDb(tables)
const access = createAccessSimulator()
const audienceCaller: { current: PersonaAvailability.Caller } = {
  current: { tenantId: HOME_TENANT_ID, userId: MEMBER_USER_ID, roleIds: [MEMBER_ROLE], departmentIds: [] },
}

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
mock.module("#lib/server/agent-config/audience-caller.ts", () => ({
  resolveAudienceCaller: async () => audienceCaller.current,
}))

const collection = await import("./+server")
const single = await import("./[id]/+server")
const builtInAvailability = await import("./availability/[name]/+server")
const improvementPolicy = await import("./improvement-policy/+server")

const list = () => collection.GET(routeEvent(`http://localhost${PATH}`))
const getOne = (id: string) => single.GET(routeEvent(`http://localhost${PATH}/${id}`, {}, { id }))
const getBuiltIn = (name: string) =>
  builtInAvailability.GET(routeEvent(`http://localhost${PATH}/availability/${name}`, {}, { name }))
const getImprovement = () => improvementPolicy.GET(routeEvent(`http://localhost${PATH}/improvement-policy`))

const listed = async () => ((await (await list()).json()) as { data: Record<string, unknown>[] }).data

beforeEach(() => {
  tables.agent_persona = [
    persona(OPEN, HOME_TENANT_ID, "open-helper"),
    persona(TEAM_ONLY, HOME_TENANT_ID, "team-helper"),
    persona(OTHER_TEAM, HOME_TENANT_ID, "other-helper"),
    persona(SWITCHED_OFF, HOME_TENANT_ID, "retired-helper", false),
    persona(FOREIGN_OPEN, FOREIGN_TENANT_ID, "open-helper"),
  ]
  tables.persona_availability = [
    availability(HOME_TENANT_ID, "team-helper", [MEMBER_ROLE]),
    availability(HOME_TENANT_ID, "other-helper", [OTHER_ROLE]),
    availability(FOREIGN_TENANT_ID, "other-helper", [MEMBER_ROLE]),
  ]
  tables.tenant = [{ id: HOME_TENANT_ID, improvementPolicy: { policy: { agents: "all", lessons: "local" } } }]
  audienceCaller.current = {
    tenantId: HOME_TENANT_ID,
    userId: MEMBER_USER_ID,
    roleIds: [MEMBER_ROLE],
    departmentIds: [],
  }
  access.signIn(adminPrincipal())
})

describe("persona reads without a configuration reader permission", () => {
  it("answers 401 on every persona read without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await getOne(OPEN)).status).toBe(401)
    expect((await getBuiltIn("plan")).status).toBe(401)
    expect((await getImprovement()).status).toBe(401)
  })

  it("lists only the enabled personas delivered to the caller, without harness or availability", async () => {
    access.signIn(principal())
    const rows = await listed()
    expect(rows.map((row) => row.name).sort()).toEqual(["open-helper", "team-helper"])
    for (const row of rows) {
      expect(Object.hasOwn(row, "harness")).toBe(false)
      expect(Object.hasOwn(row, "availability")).toBe(false)
      expect(JSON.stringify(row)).not.toContain("secret-lint")
    }
  })

  it("reads a delivered persona without its harness and hides one that is not delivered", async () => {
    access.signIn(principal())
    const response = await getOne(TEAM_ONLY)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data.name).toBe("team-helper")
    expect(Object.hasOwn(body.data, "harness")).toBe(false)
    expect(Object.hasOwn(body.data, "availability")).toBe(false)
    expect((await getOne(OTHER_TEAM)).status).toBe(404)
    expect((await getOne(SWITCHED_OFF)).status).toBe(404)
    expect((await getOne(FOREIGN_OPEN)).status).toBe(404)
  })

  it("does not let another tenant's availability row deliver a home persona", async () => {
    access.signIn(principal())
    audienceCaller.current = { ...audienceCaller.current, roleIds: [] }
    expect((await listed()).map((row) => row.name)).toEqual(["open-helper"])
  })

  it("refuses built-in availability and the improvement policy with 403", async () => {
    access.signIn(principal())
    expect((await getBuiltIn("plan")).status).toBe(403)
    expect((await getImprovement()).status).toBe(403)
  })
})

describe("persona reads with a configuration reader permission", () => {
  it("returns every persona of the tenant with harness and availability to view_configuration", async () => {
    access.signIn(principal({ flags: { view_configuration: true } }))
    const rows = await listed()
    expect(rows.map((row) => row.name).sort()).toEqual(["open-helper", "other-helper", "retired-helper", "team-helper"])
    const team = rows.find((row) => row.name === "team-helper")
    expect(team?.availability).toEqual({ roleIds: [MEMBER_ROLE] })
    expect(team?.harness).toMatchObject({ version: 1 })
    const other = (await (await getOne(OTHER_TEAM)).json()) as { data: Record<string, unknown> }
    expect(other.data.harness).toMatchObject({ version: 1 })
  })

  it("lets manage_ai and view_configuration read built-in availability and the improvement policy", async () => {
    for (const flags of [{ manage_ai: true }, { view_configuration: true }]) {
      access.signIn(principal({ flags }))
      expect((await getBuiltIn("plan")).status).toBe(200)
      expect((await getImprovement()).status).toBe(200)
    }
  })
})
