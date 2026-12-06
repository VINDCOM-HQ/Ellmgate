import { beforeEach, describe, expect, mock, test } from "bun:test"

const CONSOLE_TO_GATEWAY_TOKEN = "console-to-gateway-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "99990000-0000-4000-8000-000000000099"
const NOW = new Date("2026-09-26T10:00:00.000Z")

let configuredEnv: Record<string, string | undefined> = {}
let tenantRows: Array<{ id: string; idpDirectoryId: string; entraDirectoryId: string }> = []
let tenantLookupFails = false

mock.module("#runtime-env", () => ({ env: () => configuredEnv }))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (tenantLookupFails) throw new Error("database unavailable")
            return tenantRows
          },
        }),
      }),
    }),
  }),
}))

const { SEARCH_HEALTH_TIMEOUT_MS, fetchSearchIndexHealth } = await import("./web-search-health")

const healthyBody = {
  status: "degraded",
  checkedAt: "2026-09-26T09:59:30.000Z",
  categories: {
    general: { enabled: ["bing", "brave", "duckduckgo"], recentlyUnresponsive: ["brave"] },
    news: { enabled: ["bing news"], recentlyUnresponsive: [] },
    it: { enabled: ["github"], recentlyUnresponsive: [] },
    science: { enabled: ["arxiv"], recentlyUnresponsive: [] },
  },
  reason: "some_engines_failing",
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data: body }), { status, headers: { "content-type": "application/json" } })
}

beforeEach(() => {
  configuredEnv = { GATEWAY_URL: "http://gateway.internal:8080", CONSOLE_TO_GATEWAY_TOKEN }
  tenantRows = [{ id: TENANT, idpDirectoryId: "directory", entraDirectoryId: "directory" }]
  tenantLookupFails = false
})

const GATEWAY_INDEX_PROBE_BUDGET_MS = 5_000

describe("fetchSearchIndexHealth", () => {
  test("waits longer than the gateway's own index probe so a slow index is reported, not a timeout", () => {
    expect(SEARCH_HEALTH_TIMEOUT_MS).toBe(10_000)
    expect(SEARCH_HEALTH_TIMEOUT_MS).toBeGreaterThan(GATEWAY_INDEX_PROBE_BUDGET_MS)
  })

  test("calls the gateway admin route with the console-to-gateway Bearer token and no tenant on the wire", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return jsonResponse(healthyBody)
    }) as unknown as typeof fetch

    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("http://gateway.internal:8080/internal/v1/console/web-search/health")
    const headers = new Headers(calls[0]?.init?.headers)
    expect(headers.get("authorization")).toBe(`Bearer ${CONSOLE_TO_GATEWAY_TOKEN}`)
    expect(headers.get("x-gateway-service-token")).toBeNull()
    expect(headers.get("x-ellmgate-client")).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(headers.get("x-request-id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(health).toEqual({
      status: "degraded",
      checkedAt: "2026-09-26T09:59:30.000Z",
      categories: healthyBody.categories,
      reason: "some_engines_failing",
    })
  })

  test("fills in categories the gateway left out", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        status: "ok",
        checkedAt: "2026-09-26T09:59:30.000Z",
        categories: {},
      })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health.status).toBe("ok")
    if (health.status === "unavailable") throw new Error("expected a report")
    expect(health.categories.news).toEqual({ enabled: [], recentlyUnresponsive: [] })
    expect(health.reason).toBeNull()
  })

  test("refuses a report with a field outside the contract", async () => {
    const fetchImpl = (async () => jsonResponse({ ...healthyBody, backend: "organisation" })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "invalid_response" })
  })

  test("reports not configured when the gateway URL or token is missing, without calling out", async () => {
    configuredEnv = { CONSOLE_TO_GATEWAY_TOKEN }
    let called = false
    const fetchImpl = (async () => {
      called = true
      return jsonResponse(healthyBody)
    }) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "gateway_not_configured" })
    expect(called).toBe(false)
  })

  test("reports the tenant as unidentified before a deployment tenant is configured", async () => {
    tenantRows = []
    const health = await fetchSearchIndexHealth(TENANT, { now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "tenant_unidentified" })
  })

  test("reports a session tenant other than the deployment tenant as unidentified, without calling out", async () => {
    let called = false
    const fetchImpl = (async () => {
      called = true
      return jsonResponse(healthyBody)
    }) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(FOREIGN_TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "tenant_unidentified" })
    expect(called).toBe(false)
  })

  test("reports the tenant as unidentified when the lookup fails", async () => {
    tenantLookupFails = true
    const health = await fetchSearchIndexHealth(TENANT, { now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "tenant_unidentified" })
  })

  test("reports the gateway as unreachable when the connection fails", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed")
    }) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toEqual({
      status: "unavailable",
      reason: "gateway_unreachable",
      checkedAt: NOW.toISOString(),
    })
  })

  test("reports a gateway error status without passing the gateway's body through", async () => {
    const fetchImpl = (async () =>
      new Response("stack trace at /srv/gateway/src/main.rs:42", { status: 500 })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "gateway_error" })
    expect(JSON.stringify(health)).not.toContain("main.rs")
  })

  test("reports an unreadable answer when the body is not JSON", async () => {
    const fetchImpl = (async () => new Response("<html>proxy error</html>", { status: 200 })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "invalid_response" })
  })

  test("reports an unreadable answer when the status is unknown", async () => {
    const fetchImpl = (async () => jsonResponse({ ...healthyBody, status: "fine" })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "invalid_response" })
  })

  test("refuses an oversized answer", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ ...healthyBody, padding: "m".repeat(70_000) })) as unknown as typeof fetch
    const health = await fetchSearchIndexHealth(TENANT, { fetchImpl, now: () => NOW })
    expect(health).toMatchObject({ status: "unavailable", reason: "invalid_response" })
  })
})
