import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualDb from "#db"
import { describeItemReadSemantics } from "#lib/server/item-read-semantics.test-support.ts"

const access = createAccessSimulator()
const HOME_ID = "c1000000-0000-4000-8000-000000000001"
const FOREIGN_ID = "c9000000-0000-4000-8000-000000000009"
const owners = new Map([
  [HOME_ID, HOME_TENANT_ID],
  [FOREIGN_ID, FOREIGN_TENANT_ID],
])
const deletes: Array<{ tenantId: string; id: string }> = []
const audits: number[] = []
const auditOptions: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#db", () => ({
  ...actualDb,
  withTenantDbTransaction: async (_tenantId: string, fn: () => Promise<unknown>) => fn(),
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, status: number, options?: Record<string, unknown>) => {
    audits.push(status)
    auditOptions.push(options)
  },
}))
mock.module("#lib/server/gateway-mcp-tool-allowlist-store.ts", () => ({
  getGatewayMcpToolAllowlistEntryForAdmin: async (input: { tenantId: string; entryId: string }) => {
    if (!/^[0-9a-f-]{36}$/.test(input.entryId)) return { ok: false, reasonCode: "invalid_entry_id" }
    if (owners.get(input.entryId) !== input.tenantId) return { ok: false, reasonCode: "not_found" }
    return {
      ok: true,
      entry: { id: input.entryId, capabilityKind: "tool", capabilityNameNormalised: "search", isAllowed: true },
    }
  },
  deleteGatewayMcpToolAllowlistEntryForAdmin: async (input: { tenantId: string; entryId: string }) => {
    if (!/^[0-9a-f-]{36}$/.test(input.entryId)) return { ok: false, reasonCode: "invalid_entry_id" }
    if (owners.get(input.entryId) !== input.tenantId) return { ok: false, reasonCode: "not_found" }
    deletes.push({ tenantId: input.tenantId, id: input.entryId })
    return { ok: true }
  },
}))

const route = await import("./+server")
const { DELETE } = route

describeItemReadSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "gateway-mcp-tool-allowlists",
  checkItem: (item) => expect(item.capabilityNameNormalised).toBe("search"),
})

const remove = (id: string) =>
  DELETE(routeEvent(`http://localhost/api/v1/gateway-mcp-tool-allowlists/${id}`, { method: "DELETE" }, { id }))

describe("DELETE /api/v1/gateway-mcp-tool-allowlists/:id", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    deletes.length = 0
    audits.length = 0
    auditOptions.length = 0
  })

  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck(`/api/v1/gateway-mcp-tool-allowlists/${HOME_ID}`, "DELETE")).toBe(true)
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await remove(HOME_ID)).status).toBe(401)
    expect(deletes).toEqual([])
  })

  it("answers 403 to a signed-in user who is not an admin", async () => {
    access.signIn(principal())
    expect((await remove(HOME_ID)).status).toBe(403)
    expect(deletes).toEqual([])
  })

  it("answers 404 for another tenant's allowlist entry and deletes nothing (IDOR negative control)", async () => {
    expect((await remove(FOREIGN_ID)).status).toBe(404)
    expect(deletes).toEqual([])
  })

  it("answers 400 for an id that is not a UUID", async () => {
    expect((await remove("not-a-uuid")).status).toBe(400)
    expect(deletes).toEqual([])
  })

  it("deletes the caller's own allowlist entry and answers 204 with no body", async () => {
    const response = await remove(HOME_ID)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(deletes).toEqual([{ tenantId: HOME_TENANT_ID, id: HOME_ID }])
    expect(audits).toEqual([204])
    expect(auditOptions[0]).toEqual(
      expect.objectContaining({
        resourceId: HOME_ID,
        forceLog: true,
        details: expect.objectContaining({
          change: { v: 1, fields: ["capabilityKind", "capabilityNameNormalised", "isAllowed"], masked: ["capabilityNameNormalised"] },
        }),
      }),
    )
  })
})
