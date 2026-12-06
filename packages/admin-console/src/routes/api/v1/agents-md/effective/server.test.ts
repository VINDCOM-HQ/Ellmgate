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

const OWN_USER = "00000000-0000-4000-8000-0000000000b1"
const lookups: Array<{ tenantId: string; userId: string; groups: readonly string[] }> = []

mock.module("#lib/server/agents-md/effective.ts", () => ({
  parseTestGroups: (raw: string | null) => {
    if (!raw) return []
    const groups = raw
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean)
    if (groups.length > 50) throw new ApiError(400, "At most 50 groups can be tested")
    return groups
  },
  resolveAgentsMdEffectiveForUser: async (tenantId: string, userId: string, groups: readonly string[]) => {
    lookups.push({ tenantId, userId, groups })
    if (userId !== OWN_USER) throw new ApiError(404, "User not found")
    return {
      user: { id: userId, displayName: "Ada", email: "a@x" },
      matchedRoles: [],
      groupsTested: groups,
      effective: null,
    }
  },
}))

const { GET } = await import("./+server")

function get(query: string) {
  return GET({
    request: buildRequest(`/api/v1/agents-md/effective?${query}`, "GET"),
    url: new URL(`http://localhost/api/v1/agents-md/effective?${query}`),
  } as never)
}

beforeEach(() => {
  resetHarness()
  lookups.length = 0
})

describe("GET /api/v1/agents-md/effective", () => {
  it("is admin-only", async () => {
    harness.authMode = "unauthenticated"
    expect((await get(`userId=${OWN_USER}`)).status).toBe(401)
    harness.authMode = "member"
    expect((await get(`userId=${OWN_USER}`)).status).toBe(403)
    expect(lookups).toEqual([])
  })

  it("requires a UUID user id", async () => {
    expect((await get("")).status).toBe(400)
    expect((await get("userId=ada")).status).toBe(400)
    expect(lookups).toEqual([])
  })

  it("rejects too many test groups", async () => {
    const groups = Array.from({ length: 51 }, (_, i) => `g${i}`).join(",")
    expect((await get(`userId=${OWN_USER}&groups=${groups}`)).status).toBe(400)
  })

  it("returns 404 for another tenant's user", async () => {
    const response = await get(`userId=${FOREIGN_ID}`)
    expect(response.status).toBe(404)
    expect(lookups[0]?.tenantId).toBe(TENANT)
  })

  it("resolves within the caller's tenant with the tested groups", async () => {
    const response = await get(`userId=${OWN_USER}&groups=eng,%20ops`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(lookups).toEqual([{ tenantId: TENANT, userId: OWN_USER, groups: ["eng", "ops"] }])
    expect(harness.audits).toEqual([])
  })
})
