import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  FOREIGN_ID,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const TEMPLATE_A = "00000000-0000-4000-8000-0000000000a1"
const TEMPLATE_B = "00000000-0000-4000-8000-0000000000a2"
const calls: Array<{ tenantId: string; templateId: string | null }> = []
let currentDefault: string | null = TEMPLATE_A

function record(id: string) {
  return { id, name: id === TEMPLATE_A ? "A" : "B", content: "# x", contentSha256: "c".repeat(64) }
}

mock.module("#lib/server/agents-md/templates.ts", () => ({
  setAgentsMdDefault: async (tenantId: string, _actor: string, templateId: string | null) => {
    calls.push({ tenantId, templateId })
    if (templateId === FOREIGN_ID) throw new ApiError(404, "Template not found")
    const before = currentDefault ? record(currentDefault) : null
    currentDefault = templateId
    return { before, after: templateId ? record(templateId) : null }
  },
}))

const { PATCH } = await import("./+server")

function put(body: unknown, options: { csrf?: boolean } = {}) {
  return PATCH({ request: buildRequest("/api/v1/agents-md/default", "PATCH", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  calls.length = 0
  currentDefault = TEMPLATE_A
})

describe("PATCH /api/v1/agents-md/default", () => {
  it("refuses unauthenticated, non-admin and CSRF-less requests", async () => {
    harness.authMode = "unauthenticated"
    expect((await put({ templateId: null })).status).toBe(401)
    harness.authMode = "member"
    expect((await put({ templateId: null })).status).toBe(403)
    harness.authMode = "admin"
    expect((await put({ templateId: null }, { csrf: false })).status).toBe(403)
    expect(calls).toEqual([])
  })

  it.each([
    ["a missing template id", {}],
    ["a template id that is not a UUID", { templateId: "default" }],
    ["an unknown field", { templateId: null, extra: true }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await put(body)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("returns 404 for another tenant's template", async () => {
    expect((await put({ templateId: FOREIGN_ID })).status).toBe(404)
    expect(calls).toEqual([{ tenantId: TENANT, templateId: FOREIGN_ID }])
    expect(harness.published).toEqual([])
  })

  it("switches the default with a content summary audit and publishes", async () => {
    const response = await put({ templateId: TEMPLATE_B })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ templateId: TEMPLATE_B })
    expect(harness.audits[0]?.details).toEqual({
      section: "agents-md",
      entity: "default",
      before: { templateId: TEMPLATE_A, name: "A", sha256: "c".repeat(64), bytes: 3 },
      after: { templateId: TEMPLATE_B, name: "B", sha256: "c".repeat(64), bytes: 3 },
    })
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
  })

  it("clears the default with null", async () => {
    const response = await put({ templateId: null })
    expect((await response.json()).data).toEqual({ templateId: null })
    expect(harness.audits[0]?.details?.after).toBeNull()
  })

  it("does not audit or publish when nothing changes", async () => {
    await put({ templateId: TEMPLATE_A })
    expect(harness.audits).toEqual([])
    expect(harness.published).toEqual([])
  })
})
