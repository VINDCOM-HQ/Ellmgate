import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  FOREIGN_ID,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const OWN_USER = "00000000-0000-4000-8000-0000000000b1"
const OWN_TEMPLATE = "00000000-0000-4000-8000-0000000000a1"
const calls: Array<{ op: string; tenantId: string; userId: string; templateId?: string }> = []
let hadAssignment = true

function view(templateId: string) {
  return { userId: OWN_USER, displayName: "Ada", email: "ada@example.test", templateId, templateName: "Team" }
}

mock.module("#lib/server/agents-md/assignments.ts", () => ({
  setAgentsMdUserAssignment: async (tenantId: string, userId: string, templateId: string) => {
    calls.push({ op: "set", tenantId, userId, templateId })
    if (userId !== OWN_USER) throw new ApiError(404, "User not found")
    if (templateId !== OWN_TEMPLATE) throw new ApiError(404, "Template not found")
    return { before: null, after: view(templateId) }
  },
  removeAgentsMdUserAssignment: async (tenantId: string, userId: string) => {
    calls.push({ op: "remove", tenantId, userId })
    if (userId !== OWN_USER) throw new ApiError(404, "User not found")
    return { before: hadAssignment ? view(OWN_TEMPLATE) : null, after: null }
  },
}))

const { PATCH, DELETE } = await import("./+server")

function put(userId: string, body: unknown, options: { csrf?: boolean } = {}) {
  return PATCH({
    request: buildRequest(`/api/v1/agents-md/assignments/users/${userId}`, "PATCH", body, options),
    params: { userId },
  } as never)
}

function del(userId: string, options: { csrf?: boolean } = {}) {
  return DELETE({
    request: buildRequest(`/api/v1/agents-md/assignments/users/${userId}`, "DELETE", undefined, options),
    params: { userId },
  } as never)
}

beforeEach(() => {
  resetHarness()
  calls.length = 0
  hadAssignment = true
})

describe("PATCH /api/v1/agents-md/assignments/users/[userId]", () => {
  it("refuses unauthenticated, non-admin and CSRF-less requests", async () => {
    harness.authMode = "unauthenticated"
    expect((await put(OWN_USER, { templateId: OWN_TEMPLATE })).status).toBe(401)
    harness.authMode = "member"
    expect((await put(OWN_USER, { templateId: OWN_TEMPLATE })).status).toBe(403)
    harness.authMode = "admin"
    expect((await put(OWN_USER, { templateId: OWN_TEMPLATE }, { csrf: false })).status).toBe(403)
    expect(calls).toEqual([])
  })

  it.each([
    ["a missing template id", {}],
    ["a template id that is not a UUID", { templateId: "t1" }],
    ["an unknown field", { templateId: OWN_TEMPLATE, tenantId: FOREIGN_ID }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await put(OWN_USER, body)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("rejects a user id that is not a UUID", async () => {
    expect((await put("not-a-uuid", { templateId: OWN_TEMPLATE })).status).toBe(400)
  })

  it("returns 404 for another tenant's user or template", async () => {
    expect((await put(FOREIGN_ID, { templateId: OWN_TEMPLATE })).status).toBe(404)
    expect((await put(OWN_USER, { templateId: FOREIGN_ID })).status).toBe(404)
    expect(calls.every((call) => call.tenantId === TENANT)).toBe(true)
    expect(harness.published).toEqual([])
    expect(harness.audits).toEqual([])
  })

  it("assigns, audits before and after, and publishes", async () => {
    const response = await put(OWN_USER, { templateId: OWN_TEMPLATE })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(harness.audits[0]?.details).toEqual({
      section: "agents-md",
      entity: "user-assignment",
      change: { v: 1, fields: ["templateId", "templateName"], masked: [] },
    })
    expect(JSON.stringify(harness.audits[0]?.details)).not.toContain("ada@example.test")
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
  })
})

describe("DELETE /api/v1/agents-md/assignments/users/[userId]", () => {
  it("refuses CSRF-less and non-admin requests", async () => {
    expect((await del(OWN_USER, { csrf: false })).status).toBe(403)
    harness.authMode = "member"
    expect((await del(OWN_USER)).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("returns 404 for another tenant's user", async () => {
    expect((await del(FOREIGN_ID)).status).toBe(404)
  })

  it("removes an assignment and publishes", async () => {
    const response = await del(OWN_USER)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(harness.audits).toHaveLength(1)
    expect(harness.audits[0]?.details?.change).toEqual({ v: 1, fields: ["templateId", "templateName"], masked: [] })
    expect(harness.published).toHaveLength(1)
  })

  it("is a quiet no-op when the user had no assignment", async () => {
    hadAssignment = false
    const response = await del(OWN_USER)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(harness.audits).toEqual([])
    expect(harness.published).toEqual([])
  })
})
