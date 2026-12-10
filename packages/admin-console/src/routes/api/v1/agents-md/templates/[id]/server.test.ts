import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  FOREIGN_ID,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../../test/helpers/agents-md-route-harness"
import type { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

installRouteMocks()

const OWN_ID = "00000000-0000-4000-8000-0000000000a1"
const NOW = new Date("2026-10-05T00:00:00.000Z")
const calls: Array<{ op: string; tenantId: string; id: string; update?: AgentsMd.TemplateUpdate }> = []

function record(content = "# Old\n") {
  return {
    id: OWN_ID,
    name: "Team",
    description: "",
    content,
    contentSha256: "a".repeat(64),
    isDefault: false,
    createdBy: "x",
    updatedBy: "x",
    createdAt: NOW,
    updatedAt: NOW,
  }
}

function ownOnly(id: string) {
  if (id !== OWN_ID) throw new ApiError(404, "Template not found")
}

mock.module("#lib/server/agents-md/templates.ts", () => ({
  getAgentsMdTemplate: async (tenantId: string, id: string) => {
    calls.push({ op: "get", tenantId, id })
    return id === OWN_ID ? record() : null
  },
  updateAgentsMdTemplate: async (tenantId: string, _actor: string, id: string, update: AgentsMd.TemplateUpdate) => {
    calls.push({ op: "update", tenantId, id, update })
    ownOnly(id)
    if (update.name === "Taken") throw new ApiError(409, "A template with this name already exists")
    return {
      before: record(),
      after: { ...record(update.content ?? "# Old\n"), contentSha256: "b".repeat(64), name: update.name ?? "Team" },
    }
  },
  deleteAgentsMdTemplate: async (tenantId: string, id: string) => {
    calls.push({ op: "delete", tenantId, id })
    ownOnly(id)
    return { before: record(), after: null }
  },
}))

const { GET, PATCH, DELETE } = await import("./+server")

function path(id: string) {
  return `/api/v1/agents-md/templates/${id}`
}

function put(id: string, body: unknown, options: { csrf?: boolean } = {}) {
  return PATCH({ request: buildRequest(path(id), "PATCH", body, options), params: { id } } as never)
}

function del(id: string, options: { csrf?: boolean } = {}) {
  return DELETE({ request: buildRequest(path(id), "DELETE", undefined, options), params: { id } } as never)
}

function get(id: string) {
  return GET({ request: buildRequest(path(id), "GET"), params: { id } } as never)
}

beforeEach(() => {
  resetHarness()
  calls.length = 0
})

describe("GET /api/v1/agents-md/templates/[id]", () => {
  it("requires authentication and the admin role", async () => {
    harness.authMode = "unauthenticated"
    expect((await get(OWN_ID)).status).toBe(401)
    harness.authMode = "member"
    expect((await get(OWN_ID)).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("returns the template with its byte size", async () => {
    const response = await get(OWN_ID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.data.content).toBe("# Old\n")
    expect(body.data.bytes).toBe(6)
  })

  it("returns 404 for another tenant's template id", async () => {
    const response = await get(FOREIGN_ID)
    expect(response.status).toBe(404)
    expect(calls).toEqual([{ op: "get", tenantId: TENANT, id: FOREIGN_ID }])
  })

  it("rejects an id that is not a UUID", async () => {
    expect((await get("../etc")).status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe("PATCH /api/v1/agents-md/templates/[id]", () => {
  it("refuses without the CSRF token", async () => {
    expect((await put(OWN_ID, { content: "x" }, { csrf: false })).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("refuses a non-administrator", async () => {
    harness.authMode = "member"
    expect((await put(OWN_ID, { content: "x" })).status).toBe(403)
    expect(calls).toEqual([])
  })

  it.each([
    ["an empty body", {}],
    ["NUL in content", { content: "\u0000" }],
    ["an unknown field", { tenantId: FOREIGN_ID }],
    ["a non-boolean default flag", { isDefault: "yes" }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await put(OWN_ID, body)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("returns 404 for another tenant's template and publishes nothing", async () => {
    const response = await put(FOREIGN_ID, { content: "x" })
    expect(response.status).toBe(404)
    expect(calls[0]?.tenantId).toBe(TENANT)
    expect(harness.published).toEqual([])
    expect(harness.audits).toEqual([])
  })

  it("returns 409 when renaming onto an existing name", async () => {
    expect((await put(OWN_ID, { name: "Taken" })).status).toBe(409)
    expect(harness.published).toEqual([])
  })

  it("audits before and after as content summaries and publishes the change", async () => {
    const response = await put(OWN_ID, { content: "# New\r\n" })
    expect(response.status).toBe(200)
    expect(calls[0]?.update).toEqual({ content: "# New\n" })
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
    const details = harness.audits[0]?.details ?? {}
    expect(details).toEqual({
      section: "agents-md",
      entity: "template",
      change: { v: 1, fields: ["content", "contentSha256"], masked: ["content", "contentSha256"] },
    })
    expect(JSON.stringify(details)).not.toContain("# New")
    expect(JSON.stringify(details)).not.toContain("b".repeat(64))
  })
})

describe("DELETE /api/v1/agents-md/templates/[id]", () => {
  it("refuses without the CSRF token or the admin role", async () => {
    expect((await del(OWN_ID, { csrf: false })).status).toBe(403)
    harness.authMode = "member"
    expect((await del(OWN_ID)).status).toBe(403)
    harness.authMode = "unauthenticated"
    expect((await del(OWN_ID)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it("returns 404 for another tenant's template", async () => {
    expect((await del(FOREIGN_ID)).status).toBe(404)
    expect(harness.published).toEqual([])
  })

  it("deletes, audits and publishes", async () => {
    const response = await del(OWN_ID)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(harness.audits[0]?.details?.after).toBeUndefined()
    expect((harness.audits[0]?.details?.change as { fields: string[] }).fields).toContain("content")
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
  })
})
