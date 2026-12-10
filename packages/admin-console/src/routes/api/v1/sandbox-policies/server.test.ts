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
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"
import * as actualSandboxEntries from "#lib/server/sandbox-entries.ts"

const PATH = "/api/v1/sandbox-policies"

const access = createAccessSimulator()
const fake = createFakeDb({
  sandbox_policy: [
    { id: "11111111-0000-4000-8000-000000000001", tenantId: HOME_TENANT_ID, scope: "user", scopeId: "home" },
    { id: "99999999-0000-4000-8000-000000000009", tenantId: FOREIGN_TENANT_ID, scope: "user", scopeId: "foreign" },
  ],
})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
const audits: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))
mock.module("#lib/server/sandbox-entries.ts", () => ({
  ...actualSandboxEntries,
  resolveActorUserId: async () => null,
}))
mock.module("#db", () => ({ db: fake.db }))

const { GET, POST } = await import("./+server")

const list = (search = "") => GET(routeEvent(`http://localhost${PATH}${search}`, { method: "GET" }))
const create = (body: unknown) =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

const validPolicy = { scope: "user", scopeId: "alice@corp.example", mode: "workspace" }

beforeEach(() => {
  fake.writes.length = 0
  audits.length = 0
  access.signIn(adminPrincipal())
})

describe("/api/v1/sandbox-policies", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(validPolicy)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without the admin role", async () => {
    access.signIn(principal())
    expect((await list()).status).toBe(403)
    expect((await create(validPolicy)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("lists only the caller's tenant", async () => {
    const response = await list()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Array<{ scopeId: string }> }
    expect(body.data.map((row) => row.scopeId)).toEqual(["home"])
  })

  it("creates the policy in the caller's tenant even when the body names a foreign tenant", async () => {
    const response = await create({ ...validPolicy, tenantId: FOREIGN_TENANT_ID })
    expect(response.status).toBe(201)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
    const change = (audits[0]?.details as { change?: { fields: string[]; masked: string[] } } | undefined)?.change
    expect(change?.fields).toEqual(expect.arrayContaining(["scope", "scopeId", "mode"]))
    expect(audits[0]).toMatchObject({ forceLog: true, details: { action: "sandbox_policy.create", scope: "user" } })
    expect(JSON.stringify(audits)).not.toContain("alice@corp.example")
  })

  it("answers 400 to an invalid scope filter or body", async () => {
    expect((await list("?scope=planet")).status).toBe(400)
    for (const body of [
      { ...validPolicy, scope: "planet" },
      { ...validPolicy, scopeId: "" },
      { ...validPolicy, allowHosts: ["Not A Host"] },
      { ...validPolicy, allowPaths: ["relative/path"] },
      { ...validPolicy, allowPaths: ["/etc\r\nx"] },
    ]) {
      expect((await create(body)).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })
})
