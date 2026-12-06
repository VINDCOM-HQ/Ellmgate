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

describe("GET /api/v1/market-intelligence", () => {
  it("returns 401 without auth", async () => {
    authThrows = new ApiError(401, "Missing or invalid authentication")
    const { GET } = await import("./+server")
    expect((await GET({ request: new Request(BASE) } as never)).status).toBe(401)
  })

  it("returns availability with Cache-Control no-store", async () => {
    availability = { available: false, configured: false, enabled: false }
    const { GET } = await import("./+server")
    const response = await GET({ request: new Request(BASE) } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect((await response.json()).data).toEqual(availability)
  })
})

describe("GET /api/v1/market-intelligence/models", () => {
  it("returns 401 without auth and reads nothing", async () => {
    authThrows = new ApiError(401, "Missing or invalid authentication")
    const { GET } = await import("./models/+server")
    expect((await get(GET, `${BASE}/models`)).status).toBe(401)
    expect(reads).toEqual([])
  })

  it("answers 503 market_intelligence_not_loaded with Retry-After when nothing is stored", async () => {
    const { GET } = await import("./models/+server")
    const response = await get(GET, `${BASE}/models`)
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("60")
    expect((await response.json()).error.code).toBe("market_intelligence_not_loaded")
  })

  it("serves only the stored catalogue, sliced to the requested limit", async () => {
    stored.set(
      "models",
      Array.from({ length: 60 }, (_, i) => ({ slug: `model-${i}` })),
    )
    const { GET } = await import("./models/+server")
    const response = await get(GET, `${BASE}/models?limit=50`)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const body = await response.json()
    expect(body.data.models).toHaveLength(50)
    expect(body.data.fetchedAt).toBe(FETCHED_AT)
    expect(body.data.stale).toBe(false)
    expect(reads).toEqual([{ tenantId: TENANT, key: "models" }])
  })

  it("serves an author's models from their own stored dataset", async () => {
    stored.set("author_models:openai", [{ slug: "openai-gpt-4o" }])
    const { GET } = await import("./models/+server")
    const response = await get(GET, `${BASE}/models?author=openai`)
    expect(response.status).toBe(200)
    expect((await response.json()).data.models).toEqual([{ slug: "openai-gpt-4o" }])
    expect(reads).toEqual([{ tenantId: TENANT, key: "author_models:openai" }])
  })
})

describe("GET /api/v1/market-intelligence/benchmarks", () => {
  it("returns 400 for unsupported benchmark key", async () => {
    const { GET } = await import("./benchmarks/+server")
    const response = await get(GET, `${BASE}/benchmarks?benchmark=nope`)
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("unsupported_benchmark")
    expect(reads).toEqual([])
  })

  it("serves stored rankings, sliced to the requested limit", async () => {
    stored.set("benchmarks:coding", {
      benchmark: { key: "coding", name: "Coding" },
      availableBenchmarks: { coding: { name: "Coding" } },
      results: Array.from({ length: 30 }, (_, i) => ({ slug: `model-${i}`, benchmark_coding: 100 - i })),
    })
    const { GET } = await import("./benchmarks/+server")
    const response = await get(GET, `${BASE}/benchmarks?benchmark=coding&limit=25`)
    expect(response.status).toBe(200)
    expect((await response.json()).data.results).toHaveLength(25)
  })

  it("answers 503 when the benchmark was never loaded", async () => {
    const { GET } = await import("./benchmarks/+server")
    const response = await get(GET, `${BASE}/benchmarks?benchmark=coding`)
    expect(response.status).toBe(503)
    expect((await response.json()).error.code).toBe("market_intelligence_not_loaded")
  })
})

describe("market intelligence access and validation", () => {
  it("answers 401 to the benchmarks route without auth", async () => {
    authThrows = new ApiError(401, "Missing or invalid authentication")
    const { GET } = await import("./benchmarks/+server")
    expect((await get(GET, `${BASE}/benchmarks`)).status).toBe(401)
    expect(reads).toEqual([])
  })

  it("reads the caller's tenant and refuses a tenant id in the query", async () => {
    stored.set("author_models:openai", [])
    const { GET } = await import("./models/+server")
    const foreign = `${BASE}/models?author=openai&tenantId=f9000000-0000-4000-8000-000000000009`
    expect((await get(GET, foreign)).status).toBe(400)
    expect((await get(GET, `${BASE}/models?author=openai`)).status).toBe(200)
    expect(reads.map((read) => read.tenantId)).toEqual([TENANT])
  })

  it("refuses a refresh query parameter on the reads", async () => {
    const { GET: models } = await import("./models/+server")
    const { GET: benchmarks } = await import("./benchmarks/+server")
    expect((await get(models, `${BASE}/models?limit=10&refresh=1`)).status).toBe(400)
    expect((await get(benchmarks, `${BASE}/benchmarks?benchmark=coding&refresh=1`)).status).toBe(400)
    expect(reads).toEqual([])
  })

  it("answers 400 to an out-of-range limit or an over-long author", async () => {
    const { GET: models } = await import("./models/+server")
    const { GET: benchmarks } = await import("./benchmarks/+server")
    for (const target of [
      `${BASE}/models?limit=0`,
      `${BASE}/models?limit=abc`,
      `${BASE}/models?author=${"a".repeat(129)}`,
    ]) {
      expect((await get(models, target)).status).toBe(400)
    }
    expect((await get(benchmarks, `${BASE}/benchmarks?limit=201`)).status).toBe(400)
    expect(reads).toEqual([])
  })
})
