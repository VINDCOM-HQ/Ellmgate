import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const HOME_TENANT = "a0000000-0000-1000-8000-000000000001"

const state = {
  caller: "admin" as "admin" | "member" | "anonymous",
  refreshes: [] as Array<{ tenantId: string; request: unknown }>,
  audits: [] as unknown[],
  failure: null as ApiError | null,
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (state.caller === "anonymous") throw new ApiError(401, "Authentication required")
    if (state.caller === "member") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: HOME_TENANT, userId: "user-1", email: "admin@example.com", roles: ["admin"], session: null }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, entry: unknown) => {
    state.audits = [...state.audits, entry]
  },
}))

mock.module("#lib/server/price-per-token-catalog.ts", () => ({
  PRICE_PER_TOKEN_BENCHMARK_KEYS: ["intelligence", "coding"],
  isPricePerTokenBenchmarkKey: (value: string) => value === "intelligence" || value === "coding",
}))

mock.module("#lib/server/price-per-token-endpoints.ts", () => ({
  PRICE_PER_TOKEN_API_ENDPOINTS: [
    { slug: "amazon-bedrock", label: "Amazon Bedrock" },
    { slug: "azure", label: "Azure OpenAI" },
  ],
  isPricePerTokenApiEndpointSlug: (value: string) => value === "amazon-bedrock" || value === "azure",
}))

mock.module("#lib/server/market-intelligence-datasets.ts", () => ({
  refreshMarketDataset: async (tenantId: string, request: unknown) => {
    if (state.failure) throw state.failure
    state.refreshes = [...state.refreshes, { tenantId, request }]
    return { fetchedAt: new Date("2026-11-18T01:00:00.000Z") }
  },
}))

mock.module("#lib/server/api-utils.ts", () => {
  const parseBody = async (
    request: Request,
    schema: { safeParse: (value: unknown) => { success: boolean; data?: unknown } },
  ) => {
    const parsed = schema.safeParse(await request.json().catch(() => undefined))
    if (!parsed.success) throw new ApiError(400, "The request is not valid", "invalid_request")
    return parsed.data
  }
  return {
    ApiError,
    apiErrorResponse: houseErrorResponse,
    parseBody,
    handleError: (error: unknown) =>
      error instanceof ApiError
        ? houseErrorResponse({ status: error.status, code: error.code, message: error.message })
        : houseErrorResponse({ status: 500, message: "Internal server error" }),
  }
})

const { POST } = await import("./+server")

function post(body: unknown): Promise<Response> {
  const request = new Request("http://localhost/api/v1/market-intelligence/refreshes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return POST({ request } as never)
}

describe("POST /api/v1/market-intelligence/refreshes", () => {
  beforeEach(() => {
    state.caller = "admin"
    state.refreshes = []
    state.audits = []
    state.failure = null
  })

  it("answers 401 without a session and refreshes nothing", async () => {
    state.caller = "anonymous"
    expect((await post({ dataset: "models" })).status).toBe(401)
    expect(state.refreshes).toEqual([])
  })

  it("answers 403 to a caller without the admin permission", async () => {
    state.caller = "member"
    expect((await post({ dataset: "models" })).status).toBe(403)
    expect(state.refreshes).toEqual([])
  })

  it("is guarded by the CSRF hook", () => {
    expect(requiresCsrfCheck("/api/v1/market-intelligence/refreshes", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/market-intelligence/models", "GET")).toBe(false)
  })

  it("refreshes only the caller's own tenant and refuses a tenant in the body", async () => {
    expect((await post({ dataset: "models", tenantId: "b0000000-0000-1000-8000-000000000002" })).status).toBe(400)
    const response = await post({ dataset: "models" })
    expect(response.status).toBe(200)
    expect(state.refreshes).toEqual([{ tenantId: HOME_TENANT, request: { dataset: "models" } }])
  })

  it.each([
    ["an unknown dataset", { dataset: "everything" }],
    ["benchmarks without a key", { dataset: "benchmarks" }],
    ["author models without an author", { dataset: "author_models" }],
    ["a provider comparison with a traversal slug", { dataset: "provider_comparison", slug: "../x" }],
    ["an unknown field", { dataset: "models", refresh: 1 }],
    ["a body that is not JSON", "{"],
  ])("answers 400 to %s", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(state.refreshes).toEqual([])
  })

  it("refuses an unsupported benchmark key or endpoint", async () => {
    const benchmark = await post({ dataset: "benchmarks", benchmark: "vibes" })
    expect(benchmark.status).toBe(400)
    expect(benchmark.headers.get("x-ellmgate-error-code")).toBe("unsupported_benchmark")
    const endpoint = await post({ dataset: "endpoint_models", endpoint: "nowhere" })
    expect(endpoint.status).toBe(400)
    expect(endpoint.headers.get("x-ellmgate-error-code")).toBe("unsupported_endpoint")
    expect(state.refreshes).toEqual([])
  })

  it.each([
    [{ dataset: "benchmarks", benchmark: "coding" }],
    [{ dataset: "author_models", author: "openai" }],
    [{ dataset: "endpoint_models", endpoint: "azure" }],
    [{ dataset: "provider_comparison", slug: "openai-gpt-4o" }],
  ])("refreshes %p, answers the new fetch time and audits it", async (body) => {
    const response = await post(body)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { dataset: body.dataset, fetchedAt: "2026-11-18T01:00:00.000Z" } })
    expect(state.refreshes).toEqual([{ tenantId: HOME_TENANT, request: body }])
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toEqual(
      expect.objectContaining({
        resource: "market_intelligence",
        action: "market_intelligence.refresh",
        forceLog: true,
        details: { dataset: body.dataset, change: { v: 1, fields: [], masked: [] } },
      }),
    )
  })

  it("answers the provider failure as an error, never a stale success", async () => {
    state.failure = new ApiError(502, "Failed to load Price Per Token catalog")
    const response = await post({ dataset: "models" })
    expect(response.status).toBe(502)
    expect(state.audits).toEqual([])
  })
})
