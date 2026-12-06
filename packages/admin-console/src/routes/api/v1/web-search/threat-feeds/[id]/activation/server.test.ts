import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FEED = "f1000000-0000-4000-8000-000000000001"
const FOREIGN_FEED = "f9000000-0000-4000-8000-000000000009"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

let refusal: number | null = null
const activations: Array<{ tenantId: string; feedId: string }> = []

mock.module("#lib/server/web-threat-feeds/admin.ts", () => ({
  requireThreatFeedAdmin: async () => {
    if (refusal !== null) throw new ApiError(refusal, refusal === 401 ? "Unauthorized" : "Forbidden")
    return { tenantId: TENANT, userId: "admin-1" }
  },
  threatFeedAudit: () => () => undefined,
}))
mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  loadThreatFeeds: async () => ({
    activate: async (tenantId: string, feedId: string) => {
      if (!UUID.test(feedId)) throw new ApiError(400, "Invalid feed id", "invalid_request")
      if (feedId === FOREIGN_FEED) throw new ApiError(404, "Feed not found", "not_found")
      activations.push({ tenantId, feedId })
      return { id: feedId, active: { sha256: "a".repeat(64), entryCount: 3, activatedAt: null } }
    },
  }),
}))

const { POST } = await import("./+server")

const activate = (id: string) =>
  POST({
    request: new Request(`http://localhost/api/v1/web-search/threat-feeds/${id}/activation`, { method: "POST" }),
    params: { id },
  } as never)

beforeEach(() => {
  refusal = null
  activations.length = 0
})

describe("POST /api/v1/web-search/threat-feeds/:id/activation", () => {
  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck(`/api/v1/web-search/threat-feeds/${FEED}/activation`, "POST")).toBe(true)
  })

  it("answers 401 without a session and activates nothing", async () => {
    refusal = 401
    const response = await activate(FEED)
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(activations).toEqual([])
  })

  it("answers 403 to a caller who is not a licensed admin", async () => {
    refusal = 403
    expect((await activate(FEED)).status).toBe(403)
    expect(activations).toEqual([])
  })

  it("answers 404 for another tenant's feed (IDOR negative control)", async () => {
    expect((await activate(FOREIGN_FEED)).status).toBe(404)
    expect(activations).toEqual([])
  })

  it("answers 400 for a feed id the service refuses", async () => {
    const response = await activate("not-a-feed")
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(activations).toEqual([])
  })

  it("activates the caller's feed in the caller's tenant", async () => {
    const response = await activate(FEED)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toMatchObject({ id: FEED })
    expect(activations).toEqual([{ tenantId: TENANT, feedId: FEED }])
  })
})
