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
import * as actualActor from "#lib/server/actor-user.ts"

const PATH = "/api/v1/elevated-execution"

const HOME_USER = "b1000000-0000-4000-8000-0000000000a1"
const FOREIGN_USER = "b9000000-0000-4000-8000-0000000000f1"
const HOME_ROLE = "c1000000-0000-4000-8000-0000000000a1"
const FOREIGN_ROLE = "c9000000-0000-4000-8000-0000000000f1"
const HOME_DEVICE = "d1000000-0000-4000-8000-0000000000a1"
const FOREIGN_DEVICE = "d9000000-0000-4000-8000-0000000000f1"
const HOME_GROUP = "e1000000-0000-4000-8000-0000000000a1"
const FOREIGN_GROUP = "e9000000-0000-4000-8000-0000000000f1"

const access = createAccessSimulator()
const fake = createFakeDb({
  elevated_execution_entry: [
    {
      id: "11111111-0000-4000-8000-000000000001",
      tenantId: HOME_TENANT_ID,
      mode: "allow",
      people: { kind: "anyone" },
      devices: { kind: "selected", activationIds: [HOME_DEVICE], tokenIds: [], hostnames: [] },
      requireHardwareKey: false,
      expiresAt: null,
      note: "home entry",
      enabled: true,
      createdBy: null,
      updatedBy: null,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
    {
      id: "99999999-0000-4000-8000-000000000009",
      tenantId: FOREIGN_TENANT_ID,
      mode: "allow",
      people: { kind: "anyone" },
      devices: { kind: "any" },
      requireHardwareKey: false,
      expiresAt: null,
      note: "foreign entry",
      enabled: true,
      createdBy: null,
      updatedBy: null,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  ],
  user: [
    { id: HOME_USER, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_USER, tenantId: FOREIGN_TENANT_ID },
  ],
  role: [
    { id: HOME_ROLE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_ROLE, tenantId: FOREIGN_TENANT_ID },
  ],
  enrollment_activation: [
    { id: HOME_DEVICE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_DEVICE, tenantId: FOREIGN_TENANT_ID },
  ],
  enrollment_token: [
    { id: HOME_GROUP, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_GROUP, tenantId: FOREIGN_TENANT_ID },
  ],
})

const audits: Array<Record<string, unknown> | undefined> = []
const published: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: {
    ...actualPublisher.ConfigPublisher,
    publishConfigChanged: (tenantId: string, source: string) => {
      published.push(`${tenantId}:${source}`)
    },
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ ...actualActor, resolveActorUserId: async () => null }))
mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))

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

const valid = {
  mode: "allow",
  people: { kind: "selected", userIds: [HOME_USER], roleIds: [HOME_ROLE] },
  devices: { kind: "selected", activationIds: [HOME_DEVICE], tokenIds: [HOME_GROUP], hostnames: ["build-01"] },
  requireHardwareKey: false,
  expiresAt: null,
  note: "Release servers",
  enabled: true,
}

beforeEach(() => {
  fake.writes.length = 0
  fake.tenantScopes.length = 0
  audits.length = 0
  published.length = 0
  access.signIn(adminPrincipal())
})

describe("/api/v1/elevated-execution", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(valid)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without the security permission", async () => {
    access.signIn(principal())
    expect((await list()).status).toBe(403)
    expect((await create(valid)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("lets a configuration reader list but not create", async () => {
    access.signIn(principal({ flags: { view_configuration: true } }))
    expect((await list()).status).toBe(200)
    expect((await create(valid)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("lists only the caller's tenant, without caching", async () => {
    const response = await list()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Array<{ note: string; appliesOnEveryDevice: boolean }> }
    expect(body.data.map((row) => row.note)).toEqual(["home entry"])
    expect(body.data[0]?.appliesOnEveryDevice).toBe(false)
  })

  it("creates an entry in the caller's tenant, audits field names only and publishes", async () => {
    const response = await create(valid)
    expect(response.status).toBe(201)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
    expect(audits[0]).toMatchObject({
      forceLog: true,
      resource: "elevated_execution_entry",
      details: { action: "elevated_execution.create", mode: "allow" },
    })
    const change = (audits[0]?.details as { change?: { fields: string[] } } | undefined)?.change
    expect(change?.fields).toEqual(expect.arrayContaining(["mode", "people", "devices"]))
    expect(JSON.stringify(audits)).not.toContain("Release servers")
    expect(JSON.stringify(audits)).not.toContain("build-01")
    expect(published).toEqual([`${HOME_TENANT_ID}:elevated_execution`])
  })

  it("creates an entry naming anyone on any device", async () => {
    const response = await create({ ...valid, people: { kind: "anyone" }, devices: { kind: "any" } })
    expect(response.status).toBe(201)
    const body = (await response.json()) as { data: { appliesOnEveryDevice: boolean } }
    expect(body.data.appliesOnEveryDevice).toBe(true)
  })

  it.each([
    ["a user", { ...valid, people: { kind: "selected", userIds: [FOREIGN_USER], roleIds: [] } }],
    ["a role", { ...valid, people: { kind: "selected", userIds: [], roleIds: [FOREIGN_ROLE] } }],
    [
      "an enrolled device",
      { ...valid, devices: { kind: "selected", activationIds: [FOREIGN_DEVICE], tokenIds: [], hostnames: [] } },
    ],
    [
      "a device group",
      { ...valid, devices: { kind: "selected", activationIds: [], tokenIds: [FOREIGN_GROUP], hostnames: [] } },
    ],
  ])("refuses %s of another tenant", async (_label, body) => {
    const response = await create(body)
    expect(response.status).toBe(400)
    expect(fake.writes).toEqual([])
    expect(published).toEqual([])
  })

  it("reads and writes the entry table only inside the caller's tenant row-level security scope", async () => {
    expect((await list()).status).toBe(200)
    expect(fake.tenantScopes).toEqual([HOME_TENANT_ID])
    expect((await create(valid)).status).toBe(201)
    expect(fake.tenantScopes.length).toBeGreaterThan(1)
    expect(new Set(fake.tenantScopes)).toEqual(new Set([HOME_TENANT_ID]))
  })

  it("refuses a tenant id in the body", async () => {
    expect((await create({ ...valid, tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it.each([
    ["an unknown field", { ...valid, extra: true }],
    ["a bad mode", { ...valid, mode: "sometimes" }],
    ["an empty people selection", { ...valid, people: { kind: "selected", userIds: [], roleIds: [] } }],
    [
      "an empty device selection",
      { ...valid, devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: [] } },
    ],
    [
      "a malformed hostname",
      { ...valid, devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["bad host\r\n"] } },
    ],
    ["a note that is too long", { ...valid, note: "x".repeat(501) }],
    ["a malformed expiry", { ...valid, expiresAt: "tomorrow" }],
    ["a malformed user id", { ...valid, people: { kind: "selected", userIds: ["not-a-uuid"], roleIds: [] } }],
  ])("answers 400 to %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400)
    expect(fake.writes).toEqual([])
  })
})
