import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  principal,
  createAccessSimulator,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualDb from "#db"

const access = createAccessSimulator()
const KEY_ID = "c1000000-0000-4000-8000-000000000001"
const listCalls: Array<{ tenantId: string; integrationAccessKeyId: string }> = []
const audit = mock(async () => {})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/console-change.ts", () => ({ recordConsoleChangeAtomically: audit }))
mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (_tenantId: string, fn: () => Promise<unknown>) => fn(),
}))
mock.module("#lib/server/gateway-mcp-tool-allowlist-store.ts", () => ({
  listGatewayMcpToolAllowlistEntriesForAdmin: async (query: { tenantId: string; integrationAccessKeyId: string }) => {
    listCalls.push(query)
    return { ok: true, entries: [{ id: "e1", capabilityName: "search" }], policyVersion: "v1" }
  },
  upsertGatewayMcpToolAllowlistEntry: async () => ({ ok: true, entry: { id: "e2" } }),
}))

const { GET, POST } = await import("./+server")

const list = (query: string) => GET(routeEvent(`http://localhost/api/v1/gateway-mcp-tool-allowlists${query}`))

describe("GET /api/v1/gateway-mcp-tool-allowlists", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    listCalls.length = 0
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list(`?integrationAccessKeyId=${KEY_ID}`)).status).toBe(401)
  })

  it("answers 403 to a signed-in user who is not an admin and reads nothing", async () => {
    access.signIn(principal())
    expect((await list(`?integrationAccessKeyId=${KEY_ID}`)).status).toBe(403)
    expect(listCalls).toEqual([])
  })

  it("answers 400 without a key filter", async () => {
    expect((await list("")).status).toBe(400)
  })

  it("answers the entries as a data array scoped to the caller's tenant", async () => {
    const response = await list(`?integrationAccessKeyId=${KEY_ID}`)
    expect(await response.json()).toEqual({ data: [{ id: "e1", capabilityName: "search" }] })
    expect(listCalls).toEqual([{ tenantId: HOME_TENANT_ID, integrationAccessKeyId: KEY_ID }])
  })
})

it("saves an exact client tool rule through the audited admin route", async () => {
  access.signIn(adminPrincipal())
  const response = await POST(routeEvent("http://localhost/api/v1/gateway-mcp-tool-allowlists", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      integrationAccessKeyId: KEY_ID,
      capabilityKind: "client_function",
      capabilityName: "Read_File",
      isAllowed: false,
    }),
  }))
  expect(response.status).toBe(201)
  expect(audit).toHaveBeenCalledTimes(1)
})
