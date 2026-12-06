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
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"
import * as actualNameConflict from "#lib/server/skill-name-conflict.ts"

const PATH = "/api/v1/skills"

const access = createAccessSimulator()
const fake = createFakeDb({
  managed_skill: [
    { id: "11111111-0000-4000-8000-000000000001", tenantId: HOME_TENANT_ID, name: "home-skill" },
    { id: "99999999-0000-4000-8000-000000000009", tenantId: FOREIGN_TENANT_ID, name: "foreign-skill" },
  ],
})
const nameChecks: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))
mock.module("#lib/server/skill-name-conflict.ts", () => ({
  ...actualNameConflict,
  skillNameTaken: async (tenantId: string) => {
    nameChecks.push(tenantId)
    return false
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const { GET, POST } = await import("./+server")

const list = () => GET(routeEvent(`http://localhost${PATH}`, { method: "GET" }))
const create = (body: unknown) =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

const validSkill = { name: "release-notes", description: "Writes release notes", content: "Do the thing." }

beforeEach(() => {
  fake.writes.length = 0
  nameChecks.length = 0
  access.signIn(adminPrincipal())
})

describe("/api/v1/skills access", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(validSkill)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("lists only the caller's tenant", async () => {
    access.signIn(principal())
    const response = await list()
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Array<{ name: string }> }
    expect(body.data.map((row) => row.name)).toEqual(["home-skill"])
  })

  it("refuses a body that names a tenant, and creates the skill in the caller's tenant", async () => {
    expect((await create({ ...validSkill, tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
    expect(fake.writes).toEqual([])
    expect((await create(validSkill)).status).toBe(201)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
    expect(nameChecks).toEqual([HOME_TENANT_ID])
  })

  it("answers 400 to an invalid body", async () => {
    for (const body of [
      {},
      { ...validSkill, description: "" },
      { ...validSkill, content: "" },
      { ...validSkill, content: "x".repeat(102401) },
      { ...validSkill, disabled: "no" },
    ]) {
      expect((await create(body)).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })
})
