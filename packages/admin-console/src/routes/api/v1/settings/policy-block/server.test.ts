import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"

type AuthMode = "ok" | "unauthenticated" | "forbidden"
type View = PolicyBlock.Settings & { updatedAt: string | null }

const state = {
  auth: "ok" as AuthMode,
  roles: [] as unknown[],
  stored: { ...PolicyBlock.DEFAULTS, updatedAt: null } as View,
}
const saved: Array<{ tenantId: string; update: Record<string, unknown>; updatedBy: string | null }> = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, roles: unknown) => {
    state.roles.push(roles)
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: TENANT, userId: "admin-sub", email: "admin@example.com", roles: [], session: null }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({ userUuid: ADMIN_UUID, auditId: ADMIN_UUID, email: "admin@example.com" }),
}))

mock.module("#lib/server/policy-block-settings.ts", () => ({
  loadPolicyBlockSettings: async () => state.stored,
  savePolicyBlockSettings: async (tenantId: string, update: Record<string, unknown>, updatedBy: string | null) => {
    saved.push({ tenantId, update, updatedBy })
    const before = state.stored
    const after = { ...before, ...update, updatedAt: "2026-12-09T00:00:00.000Z" } as View
    state.stored = after
    return { before, after }
  },
}))

const route = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const PATH = "http://localhost/api/v1/settings/policy-block"

const get = () => route.GET({ request: new Request(PATH) } as never)
const patch = (body: unknown) =>
  route.PATCH({
    request: new Request(PATH, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)

describe("policy block settings route", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.roles = []
    state.stored = { ...PolicyBlock.DEFAULTS, updatedAt: null }
    saved.length = 0
    audits.length = 0
    published.length = 0
  })

  test("reads the deployment defaults: end the turn, no policy override, 2 per turn, 5 per session", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect((await response.json()).data).toEqual({
      default: "end_turn",
      allowPolicyOverride: false,
      perTurnLimit: 2,
      perSessionLimit: 5,
      updatedAt: null,
    })
    expect(state.roles[0]).toEqual(["manage_security", "view_configuration"])
  })

  test("saves a change for the caller's tenant, audits the changed field names and republishes config", async () => {
    const response = await patch({ default: "continue", perTurnLimit: 3 })
    expect(response.status).toBe(200)
    expect(saved).toEqual([
      { tenantId: TENANT, update: { default: "continue", perTurnLimit: 3 }, updatedBy: ADMIN_UUID },
    ])
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      status: 200,
      resource: "policy_block_settings",
      resourceId: TENANT,
      action: "policy_block_settings.updated",
      details: { change: { v: 1, fields: ["default", "perTurnLimit"], masked: [] } },
    })
    expect(published).toEqual([{ tenantId: TENANT, source: "policies" }])
    expect(state.roles[0]).toBe("manage_security")
  })

  test("refuses limits outside 1 to 10, unknown modes, unknown fields and an empty update", async () => {
    for (const body of [
      { perTurnLimit: 0 },
      { perSessionLimit: 11 },
      { perTurnLimit: 2.5 },
      { default: "inherit" },
      { default: "stop" },
      { allowPolicyOverride: "yes" },
      { killProcesses: true },
      {},
    ]) {
      expect((await patch(body)).status).toBe(400)
    }
    expect(saved).toEqual([])
    expect(audits).toEqual([])
  })

  test("returns 401 without a session and 403 without the security permission", async () => {
    state.auth = "unauthenticated"
    expect((await get()).status).toBe(401)
    expect((await patch({ perTurnLimit: 3 })).status).toBe(401)
    state.auth = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await patch({ perTurnLimit: 3 })).status).toBe(403)
    expect(saved).toEqual([])
  })

  test("requires the CSRF token for a change", () => {
    expect(requiresCsrfCheck("/api/v1/settings/policy-block", "PATCH")).toBe(true)
  })
})
