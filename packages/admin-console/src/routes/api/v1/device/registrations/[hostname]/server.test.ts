import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const HOME_USER_ID = "d1000000-0000-4000-8000-000000000001"
const OTHER_USER_ID = "d2000000-0000-4000-8000-000000000002"
const FOREIGN_USER_ID = "d9000000-0000-4000-8000-000000000009"
const HOME_SUBJECT = "oidc-subject-home"
const OTHER_SUBJECT = "oidc-subject-other"
const FOREIGN_SUBJECT = "oidc-subject-foreign"
const HEARTBEAT = new Date("2026-11-01T00:00:00Z")
const URL_BASE = "https://console.example.com/api/v1/device/registrations/"

const access = createAccessSimulator()
const refusal: { status: number | null } = { status: null }

const callers: Record<string, { id: string; tenantId: string }> = {
  [HOME_SUBJECT]: { id: HOME_USER_ID, tenantId: HOME_TENANT_ID },
  [OTHER_SUBJECT]: { id: OTHER_USER_ID, tenantId: HOME_TENANT_ID },
  [FOREIGN_SUBJECT]: { id: FOREIGN_USER_ID, tenantId: FOREIGN_TENANT_ID },
}

function registrations(): Record<string, unknown>[] {
  return [
    {
      id: "r-home",
      tenantId: HOME_TENANT_ID,
      userId: HOME_USER_ID,
      hostname: "home-laptop",
      lastHeartbeatAt: HEARTBEAT,
    },
    {
      id: "r-other",
      tenantId: HOME_TENANT_ID,
      userId: OTHER_USER_ID,
      hostname: "other-laptop",
      lastHeartbeatAt: HEARTBEAT,
    },
    {
      id: "r-foreign",
      tenantId: FOREIGN_TENANT_ID,
      userId: FOREIGN_USER_ID,
      hostname: "home-laptop",
      lastHeartbeatAt: HEARTBEAT,
    },
  ]
}

const tables: Record<string, Record<string, unknown>[]> = { agent_registration: registrations() }
const fake = createFakeDb(tables)
const audits: number[] = []

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async (request: Request) => {
    if (refusal.status !== null) throw new ApiError(refusal.status, "Refused")
    return access.requireAuth(request)
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async (tenantId: string, subject: string) => {
    const caller = callers[subject]
    return caller && caller.tenantId === tenantId ? { id: caller.id } : undefined
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number) => {
    audits.push(status)
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const { DELETE } = await import("./+server")

function deregister(hostname: string, headers: Record<string, string> = {}) {
  return DELETE(
    routeEvent(
      `${URL_BASE}${encodeURIComponent(hostname)}`,
      { method: "DELETE", headers: { authorization: "Bearer token", ...headers } },
      { hostname },
    ),
  ) as Promise<Response>
}

function updateWrites(): unknown[] {
  return fake.writes.filter((write) => write.op === "update").map((write) => write.condition)
}

beforeEach(() => {
  tables.agent_registration = registrations()
  fake.writes.length = 0
  audits.length = 0
  refusal.status = null
  access.signIn(principal({ tenantId: HOME_TENANT_ID, userId: HOME_SUBJECT }))
})

describe("DELETE /api/v1/device/registrations/{hostname}", () => {
  it("clears the heartbeat of the caller's own registration", async () => {
    const response = await deregister("home-laptop")
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(updateWrites()).toHaveLength(1)
    expect(audits).toEqual([204])
  })

  it("answers 401 without authentication", async () => {
    access.signOut()
    const response = await deregister("home-laptop")
    expect(response.status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 when the caller is refused", async () => {
    refusal.status = 403
    const response = await deregister("home-laptop")
    expect(response.status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("goes through the CSRF gate for cookie sessions", () => {
    expect(requiresCsrfCheck("/api/v1/device/registrations/home-laptop", "DELETE")).toBe(true)
  })

  it("cannot deregister another user's registration in the same tenant", async () => {
    const response = await deregister("other-laptop")
    expect(response.status).toBe(404)
    expect(audits).toEqual([])
  })

  it("cannot reach a registration in a foreign tenant", async () => {
    access.signIn(principal({ tenantId: HOME_TENANT_ID, userId: FOREIGN_SUBJECT }))
    const response = await deregister("home-laptop")
    expect(response.status).toBe(404)
    expect(fake.writes).toEqual([])
  })

  it.each([
    ["an empty hostname", ""],
    ["an over-long hostname", "h".repeat(256)],
    ["a hostname with a control character", "home\u0000laptop"],
  ])("refuses %s with 400", async (_label, hostname) => {
    const response = await deregister(hostname)
    expect(response.status).toBe(400)
    expect(fake.writes).toEqual([])
  })
})
