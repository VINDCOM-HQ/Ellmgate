import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FEED = "f1000000-0000-4000-8000-000000000001"
const FOREIGN_FEED = "f9000000-0000-4000-8000-000000000009"

let refusal: number | null = null
let status: "ok" | "unchanged" | "error" = "ok"
const refreshed: Array<{ tenantId: string; feedId: string | undefined }> = []

mock.module("#lib/server/web-threat-feeds/admin.ts", () => ({
  requireThreatFeedAdmin: async () => {
    if (refusal !== null) throw new ApiError(refusal, refusal === 401 ? "Unauthorized" : "Forbidden")
    return { tenantId: TENANT, userId: "admin-1" }
  },
  threatFeedAudit: () => () => undefined,
}))
mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  loadThreatFeeds: async () => ({
    refresh: async (tenantId: string, feedId: string | undefined) => {
      refreshed.push({ tenantId, feedId })
      if (feedId === "not-a-uuid") throw new ApiError(400, "Invalid feed id", "invalid_request")
      if (feedId === FOREIGN_FEED) throw new ApiError(404, "Feed not found", "not_found")
      return {
        status,
        activated: false,
        error: status === "error" ? "upstream said 500 at https://feed.example/internal" : null,
        feed: { id: feedId },
      }
    },
  }),
}))

const { POST } = await import("./+server")

const fetchFeed = (id: string) =>
  POST({
    request: new Request(`http://localhost/api/v1/web-search/threat-feeds/${id}/fetches`, { method: "POST" }),
    params: { id },
  } as never) as Promise<Response>

describe("POST /api/v1/web-search/threat-feeds/{id}/fetches", () => {
  beforeEach(() => {
    refusal = null
    status = "ok"
    refreshed.length = 0
  })

  it("answers 401 without a session", async () => {
    refusal = 401
    expect((await fetchFeed(FEED)).status).toBe(401)
    expect(refreshed).toEqual([])
  })

  it("answers 403 for a non-admin or an unlicensed tenant", async () => {
    refusal = 403
    expect((await fetchFeed(FEED)).status).toBe(403)
    expect(refreshed).toEqual([])
  })

  it("goes through the CSRF gate", () => {
    expect(requiresCsrfCheck(`/api/v1/web-search/threat-feeds/${FEED}/fetches`, "POST")).toBe(true)
  })

  it("answers 404 for a feed in another tenant", async () => {
    expect((await fetchFeed(FOREIGN_FEED)).status).toBe(404)
    expect(refreshed).toEqual([{ tenantId: TENANT, feedId: FOREIGN_FEED }])
  })

  it("answers 400 for an invalid feed id", async () => {
    expect((await fetchFeed("not-a-uuid")).status).toBe(400)
  })

  it("answers 200 with the outcome when the feed was fetched", async () => {
    const response = await fetchFeed(FEED)
    expect(response.status).toBe(200)
    expect((await response.json()).data.status).toBe("ok")
  })

  it("answers 502 threat_feed_fetch_failed without the upstream text when the fetch fails", async () => {
    status = "error"
    const response = await fetchFeed(FEED)
    expect(response.status).toBe(502)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("threat_feed_fetch_failed")
    const text = await response.text()
    expect(JSON.parse(text).error.code).toBe("threat_feed_fetch_failed")
    expect(text).not.toContain("feed.example")
  })
})
