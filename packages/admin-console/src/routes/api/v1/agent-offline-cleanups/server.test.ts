import { beforeEach, describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../test/helpers/console-route-mocks"

const HOME_AGENT = "e1000000-0000-4000-8000-000000000001"
const FOREIGN_AGENT = "e9000000-0000-4000-8000-000000000009"

const { access, fake } = installConsoleRouteMocks({
  agent_registration: [
    { id: HOME_AGENT, tenantId: HOME_TENANT_ID, agentType: "tui", revokedAt: null, lastHeartbeatAt: null },
    { id: FOREIGN_AGENT, tenantId: FOREIGN_TENANT_ID, agentType: "tui", revokedAt: null, lastHeartbeatAt: null },
  ],
})

const { POST } = await import("./+server")

function cleanUp(query = "") {
  const url = `http://localhost/api/v1/agent-offline-cleanups${query}`
  return POST(routeEvent(url, { method: "POST" }))
}

beforeEach(() => {
  access.signIn(adminPrincipal())
  fake.writes.length = 0
})

describe("POST /api/v1/agent-offline-cleanups", () => {
  it("answers 401 without a credential and deletes nothing", async () => {
    access.signOut()
    expect((await cleanUp()).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member without the admin role and deletes nothing", async () => {
    access.signIn(principal())
    expect((await cleanUp()).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token under a browser session", () => {
    expect(requiresCsrfCheck("/api/v1/agent-offline-cleanups", "POST")).toBe(true)
  })

  it("deletes only the caller's tenant registrations, even when a foreign tenant id is supplied", async () => {
    const response = await cleanUp(`?tenantId=${FOREIGN_TENANT_ID}`)
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: { deleted: number } }).data.deleted).toBe(1)
    expect(fake.writes.map((write) => write.op)).toEqual(["delete"])
  })

  it("takes no body and refuses none, so a malformed body changes nothing", async () => {
    const url = "http://localhost/api/v1/agent-offline-cleanups"
    const response = await POST(
      routeEvent(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{" }),
    )
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: { deleted: number } }).data.deleted).toBe(1)
  })
})
