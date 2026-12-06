import { beforeEach, expect, mock, test } from "bun:test"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const ingest = mock(async () => 1)
const allowance = mock(async () => {})
const authorize = mock((_request: Request) => {})
const licensed = mock(async (_feature: string) => "deployment")
mock.module("#lib/server/edition-gates.ts", () => ({ requireDeploymentLicenseFeature: licensed }))
mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService: authorize }))
mock.module("#lib/server/operational-log-limits.ts", () => ({
  consumeGatewayLogAllowance: allowance,
  OperationalLogRateLimited: class extends Error {},
}))
const host = {
  operationalLogExportAllowed: async () => true,
  findCaller: async () => undefined,
  storeLogs: async () => 0,
}
const telemetry = { logs: { ingestGatewayLogs: ingest, ingestAgentLogs: mock(async () => 0) }, otlp: {} }
const requireTelemetry = mock(async (): Promise<typeof telemetry> => telemetry)
mock.module("#lib/server/operational-log-ingest-host.ts", () => ({ operationalLogIngestHost: host }))
mock.module("#lib/server/enterprise/loaders/operational-telemetry.ts", () => ({
  requireOperationalTelemetry: requireTelemetry,
}))
const { POST } = await import("./+server")
const KEY = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
function request(body: unknown, headers: Record<string, string> = { "idempotency-key": KEY }) {
  return {
    request: new Request("http://localhost/internal/v1/gateway/logs", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { authorization: "Bearer service", ...headers },
    }),
  } as never
}
const batch = {
  entries: [{ occurredAt: new Date().toISOString(), level: "info", service: "gateway", message: "ready" }],
}
beforeEach(() => {
  useDedupeStore(createMemoryDedupeStore())
  authorize.mockReset()
  licensed.mockReset()
  licensed.mockImplementation(async () => "deployment")
  allowance.mockClear()
  ingest.mockReset()
  ingest.mockImplementation(async () => 1)
  requireTelemetry.mockReset()
  requireTelemetry.mockImplementation(async () => telemetry)
})
test("gateway log receiver authenticates and acknowledges valid bounded batches", async () => {
  const response = await POST(request(batch))
  expect(response.status).toBe(202)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual({ data: { accepted: 1 } })
  expect(allowance).toHaveBeenCalledTimes(1)
  expect(ingest).toHaveBeenCalledWith(host, batch)
})
test("gateway log receiver answers through the catalogued contract", async () => {
  const response = await POST(request(batch))
  const route = ConsoleGatewayContract.route("gateway.logs")
  expect(response.status).toBe(route.status)
  expect(route.response?.safeParse(await response.json()).success).toBe(true)
  ingest.mockImplementation(async () => -1)
  const broken = await POST(request(batch, { "idempotency-key": Bun.randomUUIDv7() }))
  expect(broken.status).toBe(500)
})
test("gateway log receiver fails closed before consuming unauthorized bodies", async () => {
  authorize.mockImplementation(() => {
    throw new ApiError(401, "unauthorized")
  })
  expect((await POST(request(batch))).status).toBe(401)
  expect(ingest).not.toHaveBeenCalled()
})
test("gateway log receiver rejects invalid data", async () => {
  expect((await POST(request({ entries: [] }))).status).toBe(400)
  expect(ingest).not.toHaveBeenCalled()
})
test("gateway log ingest needs the siemExport licence and drops nothing into storage without it", async () => {
  licensed.mockImplementation(async () => {
    throw new ApiError(403, "This feature requires an Enterprise license.")
  })
  const response = await POST(request(batch))
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(licensed).toHaveBeenCalledWith("siemExport")
  expect(allowance).not.toHaveBeenCalled()
  expect(ingest).not.toHaveBeenCalled()
})
test("without the Enterprise module the licensed receiver answers license_required and stores nothing", async () => {
  requireTelemetry.mockImplementation(async () => {
    throw new EnterpriseEditionRequired()
  })
  const response = await POST(request(batch))
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toMatchObject({ error: { code: "license_required" } })
  expect(allowance).not.toHaveBeenCalled()
  expect(ingest).not.toHaveBeenCalled()
})
test("a broken Enterprise module answers 503 without storing the batch", async () => {
  requireTelemetry.mockImplementation(async () => {
    throw new ApiError(503, "Operational telemetry export is temporarily unavailable.")
  })
  expect((await POST(request(batch))).status).toBe(503)
  expect(ingest).not.toHaveBeenCalled()
})
test("gateway log receiver refuses a non-service caller with 403", async () => {
  authorize.mockImplementation(() => {
    throw new ApiError(403, "forbidden")
  })
  expect((await POST(request(batch))).status).toBe(403)
  expect(ingest).not.toHaveBeenCalled()
})
test("a browser cookie without the service bearer cannot ingest, so there is no CSRF surface", async () => {
  authorize.mockImplementation((incoming: Request) => {
    if (incoming.headers.get("authorization") !== "Bearer service") throw new ApiError(401, "unauthorized")
  })
  const browser = new Request("http://localhost/internal/v1/gateway/logs", {
    method: "POST",
    body: JSON.stringify(batch),
    headers: { cookie: "session=browser", origin: "https://evil.example", "idempotency-key": KEY },
  })
  expect((await POST({ request: browser } as never)).status).toBe(401)
  expect(ingest).not.toHaveBeenCalled()
})
test("gateway rows cannot claim a tenant or user", async () => {
  const claimed = { entries: [{ ...batch.entries[0], tenantId: "c0000000-0000-4000-8000-000000000099" }] }
  expect((await POST(request(claimed))).status).toBe(400)
  expect(ingest).not.toHaveBeenCalled()
})
test("gateway replays are deduplicated by Idempotency-Key", async () => {
  expect((await POST(request(batch))).status).toBe(202)
  const replay = await POST(request(batch))
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual({ data: { accepted: 1 } })
  const reused = await POST(request({ entries: [{ ...batch.entries[0], message: "other" }] }))
  expect(reused.status).toBe(409)
  expect(ingest).toHaveBeenCalledTimes(1)
})
test("gateway batches need an Idempotency-Key", async () => {
  const response = await POST(request(batch, {}))
  expect(response.status).toBe(400)
  expect((await response.json()).error.code).toBe("idempotency_key_required")
  expect(ingest).not.toHaveBeenCalled()
})
test("a rate-limited gateway batch carries Retry-After", async () => {
  allowance.mockImplementation(async () => {
    throw new ApiError(429, "Too many log batches. Try again later.", "rate_limited", { retryAfterSeconds: 7 })
  })
  const response = await POST(request(batch))
  expect(response.status).toBe(429)
  expect(response.headers.get("retry-after")).toBe("7")
  expect(ingest).not.toHaveBeenCalled()
  allowance.mockImplementation(async () => {})
})
