import { beforeEach, describe, expect, it, mock } from "bun:test"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FEED = "f1000000-0000-4000-8000-000000000001"
const FOREIGN_FEED = "f9000000-0000-4000-8000-000000000009"

let refusal: number | null = null
const calls: Array<{ op: string; tenantId: string; feedId: string }> = []

mock.module("#lib/server/web-threat-feeds/admin.ts", () => ({
  requireThreatFeedAdmin: async () => {
    if (refusal !== null) throw new ApiError(refusal, refusal === 401 ? "Unauthorized" : "Forbidden")
    return { tenantId: TENANT, userId: "admin-1" }
  },
  threatFeedAudit: () => () => undefined,
}))
mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  loadThreatFeeds: async () => ({
    get: async (tenantId: string, feedId: string) => {
      calls.push({ op: "get", tenantId, feedId })
      if (feedId === FOREIGN_FEED || !/^[0-9a-f-]{36}$/.test(feedId)) throw new ApiError(404, "Threat feed not found")
      return { id: feedId, name: "Phishing feed" }
    },
    updateSchema: z.strictObject({ name: z.string().min(1).optional(), enabled: z.boolean().optional() }),
    update: async (tenantId: string, feedId: string, body: Record<string, unknown>) => {
      calls.push({ op: "update", tenantId, feedId })
      if (feedId === FOREIGN_FEED) throw new ApiError(404, "Feed not found", "not_found")
      return { id: feedId, ...body }
    },
    remove: async (tenantId: string, feedId: string) => {
      calls.push({ op: "remove", tenantId, feedId })
      if (feedId === FOREIGN_FEED) throw new ApiError(404, "Feed not found", "not_found")
      return { id: feedId }
    },
  }),
}))

const route = (await import("./+server")) as Record<string, unknown> & typeof import("./+server")

const event = (method: string, id: string, body?: unknown) =>
  ({
    request: new Request(`http://localhost/api/v1/web-search/threat-feeds/${id}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { id },
  }) as never

const patch = (id: string, body: unknown) => route.PATCH(event("PATCH", id, body))
const remove = (id: string) => route.DELETE(event("DELETE", id))

beforeEach(() => {
  refusal = null
  calls.length = 0
})

describe("/api/v1/web-search/threat-feeds/[id]", () => {
  it("updates with PATCH and has no PUT handler", () => {
    expect(route.PUT).toBeUndefined()
    expect(requiresCsrfCheck(`/api/v1/web-search/threat-feeds/${FEED}`, "PATCH")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/web-search/threat-feeds/${FEED}`, "DELETE")).toBe(true)
  })

  it("answers 401 and 403 before touching a feed", async () => {
    refusal = 401
    expect((await patch(FEED, { enabled: false })).status).toBe(401)
    refusal = 403
    expect((await remove(FEED)).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("answers 400 to an invalid update", async () => {
    expect((await patch(FEED, { enabled: "no" })).status).toBe(400)
  })

  it("answers 404 for a feed in another tenant", async () => {
    expect((await patch(FOREIGN_FEED, { enabled: false })).status).toBe(404)
    expect((await remove(FOREIGN_FEED)).status).toBe(404)
  })

  it("answers the updated feed in a data envelope", async () => {
    const response = await patch(FEED, { enabled: false })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { id: FEED, enabled: false } })
    expect(calls).toEqual([{ op: "update", tenantId: TENANT, feedId: FEED }])
  })

  it("answers 204 with no body to a DELETE", async () => {
    const response = await remove(FEED)
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
  })
})

describe("GET /api/v1/web-search/threat-feeds/[id]", () => {
  const read = (id: string) => route.GET(event("GET", id))

  it("answers 401 and 403 before reading anything", async () => {
    refusal = 401
    expect((await read(FEED)).status).toBe(401)
    refusal = 403
    expect((await read(FEED)).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("answers 404 for another tenant's feed and for a malformed id", async () => {
    expect((await read(FOREIGN_FEED)).status).toBe(404)
    expect((await read("not-a-uuid")).status).toBe(404)
  })

  it("answers the feed in a data envelope with no-store, scoped to the caller's tenant", async () => {
    const response = await read(FEED)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(((await response.json()) as { data: { id: string } }).data.id).toBe(FEED)
    expect(calls).toEqual([{ op: "get", tenantId: TENANT, feedId: FEED }])
  })
})
