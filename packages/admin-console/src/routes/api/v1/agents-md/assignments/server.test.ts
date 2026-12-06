import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const listed: string[] = []

mock.module("#lib/server/agents-md/assignments.ts", () => ({
  listAgentsMdAssignments: async (tenantId: string) => {
    listed.push(tenantId)
    return { users: [], roles: [], defaultTemplateId: null }
  },
}))

const { GET } = await import("./+server")

function get() {
  return GET({ request: buildRequest("/api/v1/agents-md/assignments", "GET") } as never)
}

beforeEach(() => {
  resetHarness()
  listed.length = 0
})

describe("GET /api/v1/agents-md/assignments", () => {
  it("is admin-only", async () => {
    harness.authMode = "unauthenticated"
    expect((await get()).status).toBe(401)
    harness.authMode = "member"
    expect((await get()).status).toBe(403)
    expect(listed).toEqual([])
  })

  it("returns the caller's assignments with no-store", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(listed).toEqual([TENANT])
    expect((await response.json()).data).toEqual({ users: [], roles: [], defaultTemplateId: null })
  })
})
