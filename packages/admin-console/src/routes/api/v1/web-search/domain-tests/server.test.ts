import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"

type AuthMode = "admin" | "member" | "unauthenticated"
let authMode: AuthMode = "admin"
const resolvedTenants: string[] = []

const basePolicy: WebSearchPolicy.Managed = {
  mode: "blocklist",
  blockedDomains: ["custom-block.example"],
  allowedDomains: ["allowed.example"],
  blockedCategories: ["malware", "social-media"],
  categoryPack: null,
  threatFeedPack: null,
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}
let policy: WebSearchPolicy.Managed = basePolicy

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: "11110000-0000-4000-8000-000000000001", userId: "u" }
  },
}))
mock.module("#lib/server/web-access-policy.ts", () => ({
  resolveWebAccessPolicy: async (tenantId: string) => {
    resolvedTenants.push(tenantId)
    return policy
  },
}))

let threatFeedDomains: string[] = []

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  activeThreatFeedPack: async () => {
    if (threatFeedDomains.length === 0) return null
    const { buildThreatFeedPack, decodePack } = await import("@ellmgate-ai/web-categories/node")
    return decodePack(buildThreatFeedPack(threatFeedDomains).bytes)
  },
}))

const { POST } = await import("./+server")

function post(body: unknown): Promise<Response> {
  const request = new Request("http://admin.test/api/v1/web-search/domain-tests", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return Promise.resolve(POST({ request } as unknown as Parameters<typeof POST>[0]))
}

beforeEach(() => {
  authMode = "admin"
  policy = basePolicy
  resolvedTenants.length = 0
  threatFeedDomains = []
})

describe("POST /api/v1/web-search/domain-tests", () => {
  it("refuses an unauthenticated request and a non-admin", async () => {
    authMode = "unauthenticated"
    expect((await post({ target: "example.com" })).status).toBe(401)
    authMode = "member"
    expect((await post({ target: "example.com" })).status).toBe(403)
    expect(resolvedTenants).toEqual([])
  })

  it("rejects input that is not a host or URL", async () => {
    const response = await post({ target: "not a host" })
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await post({})).status).toBe(400)
  })

  it("tests against the caller's own saved policy", async () => {
    const response = await post({ target: "https://a.custom-block.example/page" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { data } = await response.json()
    expect(data).toMatchObject({ host: "a.custom-block.example", verdict: "blocked_custom_domain", detail: "policy" })
    expect(data.packVersion).toMatch(/^\d{4}\.\d{2}\.\d{2}-\d+$/)
    expect(resolvedTenants).toEqual(["11110000-0000-4000-8000-000000000001"])
  })

  it("reports the bundled safety net protecting a business service from categories", async () => {
    const { data } = await (await post({ target: "github.com" })).json()
    expect(data).toMatchObject({ verdict: "allowed_by_safety_net", safetyNet: true })
  })

  it("reports the allow list", async () => {
    const { data } = await (await post({ target: "docs.allowed.example" })).json()
    expect(data).toMatchObject({ verdict: "allowed_by_allowlist", matchedPattern: "allowed.example" })
  })

  it("reports a block by the tenant's active threat feed", async () => {
    threatFeedDomains = ["feed-listed.example"]
    const { data } = await (await post({ target: "https://cdn.feed-listed.example/x" })).json()
    expect(data).toMatchObject({ verdict: "blocked_threat_feed", detail: "threat_feed", threatFeed: true })
  })

  it("reports allowlist mode", async () => {
    policy = { ...basePolicy, mode: "allowlist" }
    const { data } = await (await post({ target: "unlisted.example" })).json()
    expect(data.verdict).toBe("blocked_not_allowlisted")
  })
})

describe("POST /api/v1/web-search/domain-tests tenant boundary", () => {
  it("requires a CSRF token", () => {
    expect(requiresCsrfCheck("/api/v1/web-search/domain-tests", "POST")).toBe(true)
  })

  it("refuses a body that names a foreign tenant before any policy is read", async () => {
    const response = await post({ target: "example.com", tenantId: "f9000000-0000-4000-8000-000000000009" })
    expect(response.status).toBe(400)
    expect(resolvedTenants).toEqual([])
  })
})
