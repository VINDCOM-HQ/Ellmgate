import { ApiError } from "@vindcom/platform-core/http/api-error"
import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { beforeEach, describe, expect, it, mock } from "bun:test"
import { marketIntelligenceNotLoaded } from "#lib/server/price-per-token-errors.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FETCHED_AT = "2026-11-18T01:00:00.000Z"

let authThrows: Error | null = null
const stored = new Map<string, unknown>()
let reads: Array<{ tenantId: string; key: string }> = []

function snapshot(tenantId: string, key: string) {
  reads = [...reads, { tenantId, key }]
  if (!stored.has(key)) throw marketIntelligenceNotLoaded()
  return { data: stored.get(key), fetchedAt: new Date(FETCHED_AT), stale: false }
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authThrows) throw authThrows
    return { tenantId: TENANT, userId: "user-1", email: "admin@example.com", roles: ["admin"], session: null }
  },
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseInput: <T>(schema: { safeParse: (raw: unknown) => { success: boolean; data?: T } }, raw: unknown): T => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new ApiError(400, "The request is not valid", "invalid_request")
    return parsed.data as T
  },
  handleError: (error: unknown) =>
    error instanceof ApiError
      ? houseErrorResponse({
          status: error.status,
          code: error.code,
          message: error.message,
          details: error.details,
          retryAfterSeconds: error.retryAfterSeconds,
        })
      : houseErrorResponse({ status: 500, message: "Internal server error" }),
}))

mock.module("#lib/server/market-intelligence-datasets.ts", () => ({
  readModels: async (tenantId: string) => snapshot(tenantId, "models"),
  readAuthorModels: async (tenantId: string, author: string) => snapshot(tenantId, `author_models:${author}`),
  readBenchmarks: async (tenantId: string, benchmark: string) => snapshot(tenantId, `benchmarks:${benchmark}`),
  readEndpointModels: async (tenantId: string, endpoint: string) => snapshot(tenantId, `endpoint_models:${endpoint}`),
  readProviderComparison: async (tenantId: string, slug: string) => snapshot(tenantId, `provider_comparison:${slug}`),
}))

function get(handler: (event: never) => Promise<Response>, target: string, params: Record<string, string> = {}) {
  return handler({ request: new Request(target), url: new URL(target), params } as never)
}

let availability = { available: true, configured: true, enabled: true }

const actualPricing = await import("#lib/server/price-per-token-connection.ts")

mock.module("#lib/server/price-per-token-connection.ts", () => ({
  ...actualPricing,
  getPricePerTokenAvailability: async () => availability,
}))

const BASE = "http://localhost/api/v1/market-intelligence"

beforeEach(() => {
  authThrows = null
  availability = { available: true, configured: true, enabled: true }
  stored.clear()
  reads = []
})

describe("GET /api/v1/market-intelligence/endpoints", () => {
  it("returns 401 without auth", async () => {
    authThrows = new ApiError(401, "Missing or invalid authentication")
    const { GET } = await import("./endpoints/+server")
    expect((await GET({ request: new Request(`${BASE}/endpoints`) } as never)).status).toBe(401)
  })

  it.each([
    ["not configured", false, "market_intelligence_not_configured"],
    ["configured but not enabled", true, "market_intelligence_disabled"],
  ])("returns 503 when MCP is %s", async (_label, configured, code) => {
    availability = { available: false, configured, enabled: false }
    const { GET } = await import("./endpoints/+server")
    const response = await GET({ request: new Request(`${BASE}/endpoints`) } as never)
    expect(response.status).toBe(503)
    expect((await response.json()).error.code).toBe(code)
  })

  it("returns the endpoint allowlist", async () => {
    const { GET } = await import("./endpoints/+server")
    const response = await GET({ request: new Request(`${BASE}/endpoints`) } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.endpoints.some((row: { slug: string }) => row.slug === "amazon-bedrock")).toBe(true)
  })
})

describe("GET /api/v1/market-intelligence/endpoints/[slug]", () => {
  it("returns 400 for an unsupported endpoint slug", async () => {
    const { GET } = await import("./endpoints/[slug]/+server")
    const response = await get(GET, `${BASE}/endpoints/nope`, { slug: "nope" })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("unsupported_endpoint")
  })

  it("serves stored endpoint pricing, sliced to the limit", async () => {
    stored.set(
      "endpoint_models:amazon-bedrock",
      Array.from({ length: 50 }, (_, i) => ({ slug: `model-${i}`, pricing_source: "amazon-bedrock" })),
    )
    const { GET } = await import("./endpoints/[slug]/+server")
    const response = await get(GET, `${BASE}/endpoints/amazon-bedrock?limit=40`, { slug: "amazon-bedrock" })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.endpoint).toBe("amazon-bedrock")
    expect(body.data.models).toHaveLength(40)
    expect(body.data.fetchedAt).toBe(FETCHED_AT)
  })

  it("answers 503 market_intelligence_not_loaded instead of fetching live", async () => {
    const { GET } = await import("./endpoints/[slug]/+server")
    const response = await get(GET, `${BASE}/endpoints/azure`, { slug: "azure" })
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("60")
    expect((await response.json()).error.code).toBe("market_intelligence_not_loaded")
  })
})

describe("GET /api/v1/market-intelligence/provider-comparisons", () => {
  it("returns 400 for an invalid slug", async () => {
    const { GET } = await import("./provider-comparisons/+server")
    expect((await get(GET, `${BASE}/provider-comparisons?slug=../x`)).status).toBe(400)
    expect(reads).toEqual([])
  })

  it("serves a stored host comparison", async () => {
    stored.set("provider_comparison:openai-gpt-4o", {
      modelName: "OpenAI GPT-4o",
      slug: "openai-gpt-4o",
      providers: [{ provider: "Azure", provider_slug: "azure", input_per_1m: 2.5, output_per_1m: 10 }],
    })
    const { GET } = await import("./provider-comparisons/+server")
    const response = await get(GET, `${BASE}/provider-comparisons?slug=openai-gpt-4o`)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.slug).toBe("openai-gpt-4o")
    expect(body.data.providers[0]?.provider_slug).toBe("azure")
  })

  it("answers 503 market_intelligence_not_loaded for a comparison never refreshed", async () => {
    const { GET } = await import("./provider-comparisons/+server")
    const response = await get(GET, `${BASE}/provider-comparisons?slug=openai-gpt-4o`)
    expect(response.status).toBe(503)
    expect((await response.json()).error.code).toBe("market_intelligence_not_loaded")
  })
})

describe("market intelligence endpoint access and validation", () => {
  it("answers 401 to the endpoint and comparison routes without auth", async () => {
    authThrows = new ApiError(401, "Missing or invalid authentication")
    const { GET: endpoint } = await import("./endpoints/[slug]/+server")
    const { GET: compare } = await import("./provider-comparisons/+server")
    expect((await get(endpoint, `${BASE}/endpoints/azure`, { slug: "azure" })).status).toBe(401)
    expect((await get(compare, `${BASE}/provider-comparisons?slug=openai-gpt-4o`)).status).toBe(401)
    expect(reads).toEqual([])
  })

  it("refuses a foreign tenant id or any unknown query field", async () => {
    const foreign = "tenantId=f9000000-0000-4000-8000-000000000009"
    const { GET: endpoint } = await import("./endpoints/[slug]/+server")
    const { GET: compare } = await import("./provider-comparisons/+server")
    expect((await get(endpoint, `${BASE}/endpoints/azure?${foreign}`, { slug: "azure" })).status).toBe(400)
    expect((await get(compare, `${BASE}/provider-comparisons?slug=openai-gpt-4o&${foreign}`)).status).toBe(400)
    expect(reads).toEqual([])
  })

  it("reads only the caller's tenant", async () => {
    stored.set("endpoint_models:azure", [])
    const { GET: endpoint } = await import("./endpoints/[slug]/+server")
    await get(endpoint, `${BASE}/endpoints/azure`, { slug: "azure" })
    expect(reads).toEqual([{ tenantId: TENANT, key: "endpoint_models:azure" }])
  })

  it("answers 400 to a traversal slug, an out-of-range limit and a missing comparison slug", async () => {
    const { GET: endpoint } = await import("./endpoints/[slug]/+server")
    const { GET: compare } = await import("./provider-comparisons/+server")
    expect((await get(endpoint, `${BASE}/endpoints/x`, { slug: "../azure" })).status).toBe(400)
    expect((await get(endpoint, `${BASE}/endpoints/azure?limit=81`, { slug: "azure" })).status).toBe(400)
    expect((await get(compare, `${BASE}/provider-comparisons`)).status).toBe(400)
    expect(reads).toEqual([])
  })
})
