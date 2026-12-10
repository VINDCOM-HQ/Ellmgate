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

const ROLE_A = "00000000-0000-4000-8000-0000000000c1"
const ROLE_B = "00000000-0000-4000-8000-0000000000c2"
const TEMPLATE = "00000000-0000-4000-8000-0000000000a1"
const replaced: Array<{ tenantId: string; assignments: readonly AgentsMd.RoleAssignment[] }> = []
const listed: string[] = []

mock.module("#lib/server/agents-md/assignments.ts", () => ({
  listAgentsMdRoleAssignments: async (tenantId: string) => {
    listed.push(tenantId)
    return []
  },
  replaceAgentsMdRoleAssignments: async (tenantId: string, assignments: readonly AgentsMd.RoleAssignment[]) => {
    if (assignments.some((entry) => entry.roleId === FOREIGN_ID)) throw new ApiError(404, "Role not found")
    if (assignments.some((entry) => entry.templateId === FOREIGN_ID)) throw new ApiError(404, "Template not found")
    replaced.push({ tenantId, assignments })
    return {
      before: [],
      after: assignments.map((entry, priority) => ({ ...entry, roleName: entry.roleId, templateName: "T", priority })),
    }
  },
}))

const { GET, PATCH } = await import("./+server")

const PATH = "/api/v1/agents-md/assignments/roles"

function put(body: unknown, options: { csrf?: boolean } = {}) {
  return PATCH({ request: buildRequest(PATH, "PATCH", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  replaced.length = 0
  listed.length = 0
})

describe("GET /api/v1/agents-md/assignments/roles", () => {
  it("is admin-only", async () => {
    harness.authMode = "member"
    expect((await GET({ request: buildRequest(PATH, "GET") } as never)).status).toBe(403)
    harness.authMode = "unauthenticated"
    expect((await GET({ request: buildRequest(PATH, "GET") } as never)).status).toBe(401)
    expect(listed).toEqual([])
  })

  it("lists the caller's tenant only", async () => {
    const response = await GET({ request: buildRequest(PATH, "GET") } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(listed).toEqual([TENANT])
  })
})

describe("PATCH /api/v1/agents-md/assignments/roles", () => {
  it("refuses CSRF-less and non-admin requests", async () => {
    expect((await put({ assignments: [] }, { csrf: false })).status).toBe(403)
    harness.authMode = "member"
    expect((await put({ assignments: [] })).status).toBe(403)
    expect(replaced).toEqual([])
  })

  it.each([
    ["a bare array", [{ roleId: ROLE_A, templateId: TEMPLATE }]],
    [
      "a duplicated role",
      {
        assignments: [
          { roleId: ROLE_A, templateId: TEMPLATE },
          { roleId: ROLE_A, templateId: TEMPLATE },
        ],
      },
    ],
    ["a role id that is not a UUID", { assignments: [{ roleId: "admins", templateId: TEMPLATE }] }],
    ["a client-supplied priority", { assignments: [{ roleId: ROLE_A, templateId: TEMPLATE, priority: 0 }] }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await put(body)).status).toBe(400)
    expect(replaced).toEqual([])
  })

  it("returns 404 for another tenant's role or template", async () => {
    expect((await put({ assignments: [{ roleId: FOREIGN_ID, templateId: TEMPLATE }] })).status).toBe(404)
    expect((await put({ assignments: [{ roleId: ROLE_A, templateId: FOREIGN_ID }] })).status).toBe(404)
    expect(harness.published).toEqual([])
  })

  it("replaces the ordered list, audits it and publishes", async () => {
    const assignments = [
      { roleId: ROLE_B, templateId: TEMPLATE },
      { roleId: ROLE_A, templateId: TEMPLATE },
    ]
    const response = await put({ assignments })
    expect(response.status).toBe(200)
    expect(replaced).toEqual([{ tenantId: TENANT, assignments }])
    expect((await response.json()).data.map((row: { priority: number }) => row.priority)).toEqual([0, 1])
    expect(harness.audits[0]?.details).toEqual({
      section: "agents-md",
      entity: "role-assignments",
      change: { v: 1, fields: ["assignments"], masked: [] },
    })
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "agents-md" }])
  })

  it("accepts an empty list to clear all role assignments", async () => {
    expect((await put({ assignments: [] })).status).toBe(200)
    expect(replaced).toEqual([{ tenantId: TENANT, assignments: [] }])
  })
})
