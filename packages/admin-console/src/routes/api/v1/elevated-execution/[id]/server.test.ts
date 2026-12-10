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

const HOME_ENTRY = "11111111-0000-4000-8000-000000000001"
const FOREIGN_ENTRY = "99999999-0000-4000-8000-000000000009"
const HOME_DEVICE = "d1000000-0000-4000-8000-0000000000a1"
const FOREIGN_DEVICE = "d9000000-0000-4000-8000-0000000000f1"

function stored(id: string, tenantId: string, note: string) {
  return {
    id,
    tenantId,
    mode: "allow",
    people: { kind: "anyone" },
    devices: { kind: "selected", activationIds: [HOME_DEVICE], tokenIds: [], hostnames: [] },
    requireHardwareKey: false,
    expiresAt: null,
    note,
    enabled: true,
    createdBy: null,
    updatedBy: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  }
}

const access = createAccessSimulator()
const fake = createFakeDb({
  elevated_execution_entry: [
    stored(HOME_ENTRY, HOME_TENANT_ID, "home entry"),
    stored(FOREIGN_ENTRY, FOREIGN_TENANT_ID, "foreign entry"),
  ],
  enrollment_activation: [
    { id: HOME_DEVICE, tenantId: HOME_TENANT_ID },
    { id: FOREIGN_DEVICE, tenantId: FOREIGN_TENANT_ID },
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

const { GET, PUT, DELETE } = await import("./+server")

const url = (id: string) => `http://localhost/api/v1/elevated-execution/${id}`
const read = (id: string) => GET(routeEvent(url(id), { method: "GET" }, { id }))
const replace = (id: string, body: unknown) =>
  PUT(
    routeEvent(url(id), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { id }),
  )
const remove = (id: string) => DELETE(routeEvent(url(id), { method: "DELETE" }, { id }))

const valid = {
  mode: "approve",
  people: { kind: "anyone" },
  devices: { kind: "selected", activationIds: [HOME_DEVICE], tokenIds: [], hostnames: [] },
  requireHardwareKey: true,
  expiresAt: "2027-01-01T00:00:00.000Z",
  note: "Changed",
  enabled: true,
}

beforeEach(() => {
  fake.writes.length = 0
  fake.tenantScopes.length = 0
  audits.length = 0
  published.length = 0
  access.signIn(adminPrincipal())
})

describe("/api/v1/elevated-execution/[id]", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read(HOME_ENTRY)).status).toBe(401)
    expect((await replace(HOME_ENTRY, valid)).status).toBe(401)
    expect((await remove(HOME_ENTRY)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without the security permission", async () => {
    access.signIn(principal())
    expect((await read(HOME_ENTRY)).status).toBe(403)
    expect((await replace(HOME_ENTRY, valid)).status).toBe(403)
    expect((await remove(HOME_ENTRY)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for PUT and DELETE", () => {
    expect(requiresCsrfCheck(`/api/v1/elevated-execution/${HOME_ENTRY}`, "PUT")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/elevated-execution/${HOME_ENTRY}`, "DELETE")).toBe(true)
  })

  it("answers 404 for another tenant's entry on every method", async () => {
    expect((await read(FOREIGN_ENTRY)).status).toBe(404)
    expect((await replace(FOREIGN_ENTRY, valid)).status).toBe(404)
    expect((await remove(FOREIGN_ENTRY)).status).toBe(404)
    expect(fake.writes.filter((write) => write.op !== "delete")).toEqual([])
    expect(audits).toEqual([])
    expect(published).toEqual([])
  })

  it("reaches another tenant's entry only through the caller's own tenant scope", async () => {
    await read(FOREIGN_ENTRY)
    await replace(FOREIGN_ENTRY, valid)
    await remove(FOREIGN_ENTRY)
    expect(fake.tenantScopes.length).toBeGreaterThanOrEqual(3)
    expect(new Set(fake.tenantScopes)).toEqual(new Set([HOME_TENANT_ID]))
  })

  it("answers 400 for a malformed id before reading anything", async () => {
    expect((await read("not-an-id")).status).toBe(400)
    expect((await remove("not-an-id")).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("reads, updates and deletes the caller's entry", async () => {
    const got = await read(HOME_ENTRY)
    expect(got.status).toBe(200)
    expect(got.headers.get("cache-control")).toBe("no-store")

    const updated = await replace(HOME_ENTRY, valid)
    expect(updated.status).toBe(200)
    const update = fake.writes.find((write) => write.op === "update")
    expect(update?.values).toMatchObject({ mode: "approve", requireHardwareKey: true, note: "Changed" })
    expect(audits[0]).toMatchObject({ details: { action: "elevated_execution.update", mode: "approve" } })
    const change = (audits[0]?.details as { change?: { fields: string[] } } | undefined)?.change
    expect(change?.fields).toEqual(expect.arrayContaining(["mode", "requireHardwareKey", "note"]))
    expect(JSON.stringify(audits)).not.toContain("Changed")

    const deleted = await remove(HOME_ENTRY)
    expect(deleted.status).toBe(204)
    expect(audits[1]).toMatchObject({ details: { action: "elevated_execution.delete" } })
    expect(published).toEqual([`${HOME_TENANT_ID}:elevated_execution`, `${HOME_TENANT_ID}:elevated_execution`])
  })

  it("refuses an update that names another tenant's device", async () => {
    const body = { ...valid, devices: { kind: "selected", activationIds: [FOREIGN_DEVICE], tokenIds: [], hostnames: [] } }
    expect((await replace(HOME_ENTRY, body)).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("answers 400 to an invalid update", async () => {
    expect((await replace(HOME_ENTRY, { ...valid, mode: "maybe" })).status).toBe(400)
    expect((await replace(HOME_ENTRY, { ...valid, unknown: 1 })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })
})
