import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../test/helpers/agents-md-route-harness"
import type { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

installRouteMocks()

const created: Array<{ tenantId: string; actorId: string; input: AgentsMd.TemplateCreate }> = []
const listed: string[] = []
let duplicate = false

const NOW = new Date("2026-10-05T00:00:00.000Z")

mock.module("#lib/server/agents-md/templates.ts", () => ({
  listAgentsMdTemplates: async (tenantId: string) => {
    listed.push(tenantId)
    return [{ id: "t1", name: "Team", bytes: 3 }]
  },
  createAgentsMdTemplate: async (tenantId: string, actorId: string, input: AgentsMd.TemplateCreate) => {
    if (duplicate) throw new ApiError(409, "A template with this name already exists")
    created.push({ tenantId, actorId, input })
    return {
      before: null,
      after: {
        id: "00000000-0000-4000-8000-0000000000a1",
        ...input,
        contentSha256: "f".repeat(64),
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: NOW,
        updatedAt: NOW,
      },
    }
  },
}))

const { GET, POST } = await import("./+server")

const PATH = "/api/v1/agents-md/templates"

function post(body: unknown, options: { csrf?: boolean; raw?: string } = {}) {
  return POST({ request: buildRequest(PATH, "POST", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  created.length = 0
  listed.length = 0
  duplicate = false
})

describe("GET /api/v1/agents-md/templates", () => {
  it("refuses an unauthenticated caller with no-store", async () => {
    harness.authMode = "unauthenticated"
    const response = await GET({ request: buildRequest(PATH, "GET") } as never)
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(listed).toEqual([])
  })

  it("refuses a non-administrator, because templates are admin-only even to read", async () => {
    harness.authMode = "member"
    const response = await GET({ request: buildRequest(PATH, "GET") } as never)
    expect(response.status).toBe(403)
    expect(harness.requiredPermissions).toEqual([["manage_ai", "view_configuration"]])
    expect(listed).toEqual([])
  })

  it("lists only the caller's tenant", async () => {
    const response = await GET({ request: buildRequest(PATH, "GET") } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(listed).toEqual([TENANT])
    expect((await response.json()).data).toEqual([{ id: "t1", name: "Team", bytes: 3 }])
  })
})

describe("POST /api/v1/agents-md/templates", () => {
  it("refuses an unauthenticated caller", async () => {
    harness.authMode = "unauthenticated"
    expect((await post({ name: "A", content: "b" })).status).toBe(401)
    expect(created).toEqual([])
  })

  it("refuses a non-administrator", async () => {
    harness.authMode = "member"
    expect((await post({ name: "A", content: "b" })).status).toBe(403)
    expect(created).toEqual([])
    expect(harness.published).toEqual([])
  })

  it("refuses a request without the CSRF token", async () => {
    const response = await post({ name: "A", content: "b" }, { csrf: false })
    expect(response.status).toBe(403)
    expect(created).toEqual([])
  })

  it.each([
    ["an empty name", { name: "", content: "x" }],
    ["a name with a control character", { name: "a\tb", content: "x" }],
    ["an over-long name", { name: "n".repeat(129), content: "x" }],
    ["empty content", { name: "A", content: "" }],
    ["content with NUL", { name: "A", content: "a\u0000b" }],
    ["content over 64 KiB", { name: "A", content: "a".repeat(65537) }],
    ["a client-supplied sha", { name: "A", content: "x", contentSha256: "0".repeat(64) }],
    ["a foreign tenant id", { name: "A", content: "x", tenantId: "someone-else" }],
  ])("rejects %s with 400", async (_label, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(created).toEqual([])
    expect(harness.audits).toEqual([])
  })

  it("rejects a body that is not JSON", async () => {
    expect((await post(undefined, { raw: "{nope" })).status).toBe(400)
  })

  it("returns 409 for a duplicate name and publishes nothing", async () => {
    duplicate = true
    const response = await post({ name: "Team", content: "x" })
    expect(response.status).toBe(409)
    expect(harness.published).toEqual([])
    expect(harness.audits).toEqual([])
  })

  it("creates with normalised content, audits a content summary and publishes the change", async () => {
    const response = await post({ name: " Team ", content: "﻿# Rules\r\n", isDefault: true })
    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(created).toEqual([
      {
        tenantId: TENANT,
        actorId: "admin-subject",
        input: { name: "Team", description: "", content: "# Rules\n", isDefault: true },
      },
    ])
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
    expect(harness.audits).toHaveLength(1)
    const details = harness.audits[0]?.details ?? {}
    expect(details).toEqual({
      section: "agents-md",
      entity: "template",
      change: {
        v: 1,
        fields: expect.arrayContaining(["name", "description", "content", "isDefault", "contentSha256"]),
        masked: expect.arrayContaining(["content", "contentSha256"]),
      },
    })
    expect((details.change as { masked: string[] }).masked).toHaveLength(2)
    expect(JSON.stringify(details)).not.toContain("# Rules")
  })
})
