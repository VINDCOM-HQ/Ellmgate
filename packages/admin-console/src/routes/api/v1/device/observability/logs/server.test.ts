import { beforeEach, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const auth = { tenantId: "deployment", userId: "subject", subjectSpace: "console" as const }
const authorize = mock(async (_request: Request) => auth)
const entitled = mock(async () => {})
const ingest = mock(async () => 1)
const allowance = mock(async () => {})
const gate: { purposes: string[]; refusal: Response | null; suspended: boolean } = {
  purposes: [],
  refusal: null,
  suspended: false,
}
mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({ requireAgentAuth: authorize }))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: "user-1",
    email: "member@corp.example",
    displayName: "Member",
    suspendedAt: gate.suspended ? new Date() : null,
  }),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    gate.purposes.push(purpose)
    return gate.refusal
      ? { kind: "respond", response: gate.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: {} }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({ requireLicenseFeature: entitled }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ assertDeploymentTenant: async () => "bound-deployment" }))
const host = {
  operationalLogExportAllowed: async () => true,
  findCaller: async () => undefined,
  storeLogs: async () => 0,
}
const telemetry = { logs: { ingestAgentLogs: ingest, ingestGatewayLogs: mock(async () => 0) }, otlp: {} }
const requireTelemetry = mock(async (): Promise<typeof telemetry> => telemetry)
mock.module("#lib/server/operational-log-ingest-host.ts", () => ({ operationalLogIngestHost: host }))
mock.module("#lib/server/enterprise/loaders/operational-telemetry.ts", () => ({
  requireOperationalTelemetry: requireTelemetry,
}))
mock.module("#lib/server/operational-log-limits.ts", () => ({
  consumeAgentLogAllowance: allowance,
  OperationalLogRateLimited: class extends Error {},
}))
const { POST } = await import("./+server")
const KEY = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const entry = { occurredAt: new Date().toISOString(), service: "ellmgate-engine", level: "info", message: "ready" }
const batch = { entries: [entry] }
function event(body: unknown = batch, headers: Record<string, string> = {}) {
  return {
    request: new Request("http://localhost/api/v1/device/observability/logs", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { authorization: "Bearer agent", "idempotency-key": KEY, ...headers },
    }),
  } as never
}
beforeEach(() => {
  useDedupeStore(createMemoryDedupeStore())
  gate.purposes = []
  gate.refusal = null
  gate.suspended = false
  entitled.mockReset()
  authorize.mockReset()
  authorize.mockImplementation(async () => auth)
  ingest.mockReset()
  ingest.mockImplementation(async () => 1)
  allowance.mockClear()
  requireTelemetry.mockReset()
  requireTelemetry.mockImplementation(async () => telemetry)
})
test("agent route binds auth identity and answers 202 with the data envelope", async () => {
  const response = await POST(event())
  expect(response.status).toBe(202)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual({ data: { accepted: 1 } })
  expect(allowance).toHaveBeenCalledWith("bound-deployment", "subject")
  expect(ingest).toHaveBeenCalledWith(
    host,
    { tenantId: "bound-deployment", userId: "subject", subjectSpace: "console" },
    batch,
  )
})
test("caller-supplied tenant or user claims are refused, never stored", async () => {
  for (const claim of [{ tenantId: "c0000000-0000-4000-8000-000000000099" }, { userId: "spoofed" }]) {
    const response = await POST(
      event({ entries: [{ ...entry, ...claim }] }, { "idempotency-key": `${KEY}-${Object.keys(claim)[0]}` }),
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("invalid_request")
  }
  expect(ingest).not.toHaveBeenCalled()
})
test("a replay with the same key and body answers 200 with the original count and stores nothing", async () => {
  expect((await POST(event())).status).toBe(202)
  const replay = await POST(event())
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual({ data: { accepted: 1 } })
  expect(ingest).toHaveBeenCalledTimes(1)
})
test("the same key with a different body is refused with 409", async () => {
  expect((await POST(event())).status).toBe(202)
  const reused = await POST(event({ entries: [{ ...entry, message: "other" }] }))
  expect(reused.status).toBe(409)
  expect(reused.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_reused")
  expect(ingest).toHaveBeenCalledTimes(1)
})
test("idempotency keys are scoped to the authenticated subject", async () => {
  expect((await POST(event())).status).toBe(202)
  authorize.mockImplementation(async () => ({ tenantId: "deployment", userId: "other-subject" }))
  const other = await POST(event({ entries: [{ ...entry, message: "other" }] }))
  expect(other.status).toBe(202)
  expect(ingest).toHaveBeenCalledTimes(2)
  expect(ingest).toHaveBeenLastCalledWith(
    host,
    { tenantId: "bound-deployment", userId: "other-subject" },
    expect.anything(),
  )
})
test("a batch without an Idempotency-Key is refused before storage", async () => {
  const request = new Request("http://localhost/api/v1/device/observability/logs", {
    method: "POST",
    body: JSON.stringify(batch),
    headers: { authorization: "Bearer agent" },
  })
  const response = await POST({ request } as never)
  expect(response.status).toBe(400)
  expect((await response.json()).error.code).toBe("idempotency_key_required")
  expect(ingest).not.toHaveBeenCalled()
})
test("an invalid batch is refused with the entry path and nothing is stored", async () => {
  const response = await POST(event({ entries: [entry, { ...entry, level: "fatal" }] }))
  expect(response.status).toBe(400)
  expect((await response.json()).error.details.issues[0].path).toBe("entries.1.level")
  expect(ingest).not.toHaveBeenCalled()
})
test("a browser session cookie without a bearer cannot ingest, so there is no CSRF surface", async () => {
  authorize.mockImplementation(async (request: Request) => {
    if (!request.headers.get("authorization")) throw new ApiError(401, "unauthorized")
    return auth
  })
  const request = new Request("http://localhost/api/v1/device/observability/logs", {
    method: "POST",
    body: JSON.stringify(batch),
    headers: { cookie: "session=browser", origin: "https://evil.example", "idempotency-key": KEY },
  })
  expect((await POST({ request } as never)).status).toBe(401)
  expect(ingest).not.toHaveBeenCalled()
})
test("agent route denies missing authentication before ingestion", async () => {
  authorize.mockImplementation(async () => {
    throw new ApiError(401, "unauthorized")
  })
  expect((await POST(event())).status).toBe(401)
  expect(ingest).not.toHaveBeenCalled()
})
test("agent log export requires its actual licence entitlement", async () => {
  entitled.mockImplementation(async () => {
    throw new ApiError(403, "unlicensed")
  })
  expect((await POST(event())).status).toBe(403)
  expect(ingest).not.toHaveBeenCalled()
})
test("without the Enterprise module the licensed agent route answers license_required", async () => {
  requireTelemetry.mockImplementation(async () => {
    throw new EnterpriseEditionRequired()
  })
  const response = await POST(event())
  expect(response.status).toBe(403)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toMatchObject({ error: { code: "license_required" } })
  expect(allowance).not.toHaveBeenCalled()
  expect(ingest).not.toHaveBeenCalled()
})
test("agent log ingest asks the device gate with the logs proof purpose", async () => {
  expect((await POST(event())).status).toBe(202)
  expect(gate.purposes).toEqual(["logs"])
})
test("a device gate refusal is returned before any licence check or ingestion", async () => {
  gate.refusal = Response.json(
    { error: { code: "enrolled_device_required", message: "An enrolled device is required", status: 403 } },
    { status: 403 },
  )
  const response = await POST(event())
  expect(response.status).toBe(403)
  expect((await response.json()).error.code).toBe("enrolled_device_required")
  expect(entitled).not.toHaveBeenCalled()
  expect(allowance).not.toHaveBeenCalled()
  expect(ingest).not.toHaveBeenCalled()
})
test("a suspended account is refused before the device gate", async () => {
  gate.suspended = true
  expect((await POST(event())).status).toBe(403)
  expect(gate.purposes).toEqual([])
  expect(ingest).not.toHaveBeenCalled()
})
