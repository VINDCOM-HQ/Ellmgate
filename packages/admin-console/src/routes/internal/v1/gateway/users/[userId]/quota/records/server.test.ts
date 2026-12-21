import { beforeEach, describe, expect, mock, test } from "bun:test"

const USER_IDP = "b0000000-0000-4000-8000-000000000002"
const TENANT_DB = "c0000000-0000-4000-8000-000000000003"
const USER_DB = "d0000000-0000-4000-8000-000000000004"
const SESSION_ID = "e0000000-0000-4000-8000-000000000005"

let insertedRows: Array<Record<string, unknown>> = []
let dailyUpserts: Array<Record<string, unknown>> = []

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {},
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT_DB,
}))

const PRINCIPAL_IDP = "b0000000-0000-4000-8000-0000000000e1"
const PRINCIPAL_DB = "d0000000-0000-4000-8000-0000000000e1"

mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async (_tenantId: string, userId: string) =>
    userId === PRINCIPAL_IDP
      ? { id: PRINCIPAL_DB, enabled: true, suspendedAt: null, idpUserId: "service:evaluations" }
      : { id: USER_DB, enabled: true, suspendedAt: null, idpUserId: "oid-human" },
}))

mock.module("#lib/server/usage-pricing.ts", () => ({
  resolveUsageValuation: async () => ({
    costMicroCents: 42,
    pricingStatus: "priced",
    pricingSource: "models_dev",
    pricingRates: { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 1, cacheWritePerMillion: 1 },
    currency: "USD",
  }),
}))

mock.module("#lib/server/usage-attribution.ts", () => ({
  resolveUsageAttribution: async () => ({
    departmentId: null,
    costCentre: null,
    membershipId: null,
  }),
  upsertTokenUsageDaily: async (input: Record<string, unknown>) => {
    dailyUpserts.push(input)
  },
}))

const AGENT_ID = "f0000000-0000-4000-8000-000000000006"

const mockResolveIntegrationAgentForUsage = mock(
  async (params: { tenantId: string; userId: string; agentId: string }) => {
    if (params.agentId === AGENT_ID) return AGENT_ID
    return null
  },
)

mock.module("#lib/server/integration-service-user.ts", () => ({
  resolveIntegrationAgentForUsage: mockResolveIntegrationAgentForUsage,
}))

let ledgerEntries: Array<Record<string, unknown>> = []

mock.module("#lib/server/usage-ledger.ts", () => ({
  recordUsageEntry: async (entry: Record<string, unknown>) => {
    const keyOf = (row: Record<string, unknown>) =>
      row.idempotencyKey ? `idem:${String(row.idempotencyKey)}` : row.traceId ? `trace:${String(row.traceId)}` : null
    const key = keyOf(entry)
    const duplicate = key !== null && ledgerEntries.some((row) => keyOf(row) === key)
    if (duplicate) return { recorded: false, duplicate: true }
    ledgerEntries.push(entry)
    insertedRows.push(entry)
    dailyUpserts.push(entry)
    return { recorded: true, duplicate: false }
  },
}))

const { POST } = await import("./+server")

describe("gateway quota/records", () => {
  beforeEach(() => {
    insertedRows = []
    dailyUpserts = []
    ledgerEntries = []
    mockResolveIntegrationAgentForUsage.mockClear()
  })

  async function post(
    body: Record<string, unknown>,
    params = { userId: USER_IDP },
    extraHeaders: Record<string, string> = {},
  ) {
    return POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), ...extraHeaders },
        body: JSON.stringify(body),
      }),
      params,
    } as never)
  }

  const baseBody = {
    modelId: "gpt-4o",
    providerId: "openai",
    inputTokens: 10,
    outputTokens: 5,
  }

  test("preserves occurrence time and measurement provenance across delayed delivery", async () => {
    const response = await post({
      ...baseBody,
      occurredAt: "2026-10-01T23:59:59.000Z",
      measurementSource: "estimated",
    })
    expect(response.status).toBe(202)
    expect((insertedRows[0]?.eventTime as Date).toISOString()).toBe("2026-10-01T23:59:59.000Z")
    expect(insertedRows[0]?.measurementSource).toBe("estimated")
  })

  test("accepts the optional fields a gateway sends as null and records them as absent", async () => {
    const response = await post({
      ...baseBody,
      sessionId: null,
      requestId: null,
      durationMs: null,
      reservationId: null,
      clientId: null,
      clientType: null,
      occurredAt: "2026-10-01T23:59:59.000Z",
      measurementSource: "reported",
    })
    expect(response.status).toBe(202)
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]?.sessionId ?? null).toBeNull()
    expect(insertedRows[0]?.traceId ?? null).toBeNull()
    expect(insertedRows[0]?.latencyMs ?? null).toBeNull()
    expect(insertedRows[0]?.reservationId ?? null).toBeNull()
  })

  test("records a long agent turn whose duration runs past an hour", async () => {
    const response = await post({ ...baseBody, requestId: "req-long", durationMs: 5 * 60 * 60 * 1000 })
    expect(response.status).toBe(202)
    expect(insertedRows[0]?.latencyMs).toBe(5 * 60 * 60 * 1000)
  })

  test("rejects future timestamps and invalid provenance", async () => {
    expect((await post({ ...baseBody, occurredAt: "2999-01-01T00:00:00Z" })).status).toBe(400)
    expect((await post({ ...baseBody, measurementSource: "invoiced" })).status).toBe(400)
    expect(insertedRows).toHaveLength(0)
  })

  test("maps the gateway clientId to a usage source instead of defaulting to webui", async () => {
    const response = await post({ ...baseBody, requestId: "req-tui", clientId: "ellmgate-tui" })
    expect(response.status).toBe(202)
    expect(insertedRows[0]?.usageSource).toBe("tui")
    expect(insertedRows[0]?.costMicroCents).toBe(42)
  })

  test("records an unknown or missing clientId with no usage source", async () => {
    await post({ ...baseBody, requestId: "req-none", clientId: null })
    await post({ ...baseBody, requestId: "req-unknown", clientId: "enterprise-idp-app" })
    expect(insertedRows.map((row) => row.usageSource)).toEqual([null, null])
  })

  test("labels the console assistant and admin chat clients", async () => {
    await post({ ...baseBody, requestId: "req-assistant", clientId: "ellmgate-console" })
    await post({ ...baseBody, requestId: "req-chat", clientId: "ellmgate-console-chat" })
    expect(insertedRows.map((row) => row.usageSource)).toEqual(["console_assistant", "admin_chat"])
  })

  test("records the persona name a client turn carried", async () => {
    const response = await post({ ...baseBody, requestId: "req-persona", clientType: "tui", personaName: "code-review" })
    expect(response.status).toBe(202)
    expect(insertedRows[0]?.personaName).toBe("code-review")
    expect(insertedRows[0]?.usageSource).toBe("tui")
  })

  test("records no persona when the gateway sends none", async () => {
    await post({ ...baseBody, requestId: "req-no-persona", clientType: "desktop" })
    expect(insertedRows[0]?.personaName).toBeNull()
  })

  test("refuses a persona name outside the persona name rules", async () => {
    for (const personaName of ["Code Review", "", "-x", "p".repeat(129), null]) {
      expect((await post({ ...baseBody, personaName })).status).toBe(400)
    }
    expect(insertedRows).toHaveLength(0)
  })

  test("labels integration traffic as integration", async () => {
    await post({ ...baseBody, agentId: AGENT_ID, clientId: "ellmgate-webui" })
    expect(insertedRows[0]?.usageSource).toBe("integration")
  })

  test("is idempotent on the Idempotency-Key", async () => {
    const headers = { "idempotency-key": "usage-key-0000000001" }
    const first = await post({ ...baseBody, requestId: "req-dup" }, undefined, headers)
    const second = await post({ ...baseBody, requestId: "req-dup" }, undefined, headers)
    expect(first.status).toBe(202)
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ data: { duplicate: true } })
    expect(insertedRows).toHaveLength(1)
  })

  test("dedupes gateway retries on the Idempotency-Key header when no request_id is sent", async () => {
    const headers = { "idempotency-key": "req-idem-0000000001" }
    await post(baseBody, undefined, headers)
    const retry = await post(baseBody, undefined, headers)
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual({ data: { duplicate: true } })
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]?.idempotencyKey).toBe("req-idem-0000000001")
    expect(insertedRows[0]?.traceId).toBeNull()
  })

  test("dedupes on the Idempotency-Key header before request_id so each upstream attempt is recorded", async () => {
    await post({ ...baseBody, requestId: "req-shared" }, undefined, { "idempotency-key": "attempt-000000001" })
    await post({ ...baseBody, requestId: "req-shared" }, undefined, { "idempotency-key": "attempt-000000002" })
    const retry = await post({ ...baseBody, requestId: "req-shared" }, undefined, {
      "idempotency-key": "attempt-000000002",
    })
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual({ data: { duplicate: true } })
    expect(insertedRows.map((row) => row.idempotencyKey)).toEqual(["attempt-000000001", "attempt-000000002"])
    expect(insertedRows.map((row) => row.traceId)).toEqual(["req-shared", "req-shared"])
  })

  test("labels usage from an allowlisted clientType before the clientId map", async () => {
    await post({ ...baseBody, requestId: "ct-1", clientType: "desktop", clientId: "ellmgate-webui" })
    await post({ ...baseBody, requestId: "ct-2", clientType: "VSCode", clientId: null })
    await post({ ...baseBody, requestId: "ct-3", clientType: "webui" })
    expect(insertedRows.map((row) => row.usageSource)).toEqual(["desktop", "vscode", "webui"])
  })

  test("falls back to the clientId map, then null, for an unknown clientType", async () => {
    await post({ ...baseBody, requestId: "ct-4", clientType: "integration", clientId: "ellmgate-tui" })
    await post({ ...baseBody, requestId: "ct-5", clientType: "spoofed", clientId: "unknown-app" })
    await post({ ...baseBody, requestId: "ct-6", clientType: null, clientId: null })
    expect(insertedRows.map((row) => row.usageSource)).toEqual(["tui", null, null])
  })

  test("records evaluation service principal usage with the gateway supplied usage_source", async () => {
    const response = await post(
      {
        ...baseBody,
        requestId: "eval-1",
        usageSource: "evaluation",
        clientId: "ellmgate-tui",
      },
      { userId: PRINCIPAL_IDP },
    )
    expect(response.status).toBe(202)
    expect(insertedRows[0]).toMatchObject({ userId: PRINCIPAL_DB, usageSource: "evaluation" })
  })

  test("labels principal usage as evaluation even when usage_source is omitted", async () => {
    await post({ ...baseBody, requestId: "eval-2" }, { userId: PRINCIPAL_IDP })
    expect(insertedRows[0]?.usageSource).toBe("evaluation")
  })

  test("refuses a gateway usage_source for a human user", async () => {
    const response = await post({ ...baseBody, requestId: "eval-3", usageSource: "evaluation" })
    expect(response.status).toBe(403)
    expect(insertedRows).toHaveLength(0)
  })

  test("rejects usage_source values outside the allowlist", async () => {
    const response = await post({ ...baseBody, requestId: "eval-4", usageSource: "webui" }, { userId: PRINCIPAL_IDP })
    expect(response.status).toBe(400)
    expect(insertedRows).toHaveLength(0)
  })

  test("rejects a malformed Idempotency-Key header", async () => {
    const response = await post(baseBody, undefined, { "idempotency-key": "bad key with spaces" })
    expect(response.status).toBe(400)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("invalid_idempotency_key")
    expect(insertedRows).toHaveLength(0)
  })

  test("requires an Idempotency-Key on every usage record", async () => {
    const response = await POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(baseBody),
      }),
      params: { userId: USER_IDP },
    } as never)
    expect(response.status).toBe(400)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_required")
    expect(insertedRows).toHaveLength(0)
  })

  test("refuses a foreign-tenant id in the body: the tenant is never on the wire", async () => {
    const response = await post({ ...baseBody, tenantId: "99999999-0000-4000-8000-000000000001" })
    expect(response.status).toBe(400)
    expect(insertedRows).toHaveLength(0)
  })

  test("refuses a user id in the body: the path names the user once", async () => {
    const response = await post({ ...baseBody, userId: USER_IDP })
    expect(response.status).toBe(400)
    expect(insertedRows).toHaveLength(0)
  })

  test("records usage under the deployment tenant derived on the server", async () => {
    const response = await post(baseBody)
    expect(response.status).toBe(202)
    expect(insertedRows[0]?.tenantId).toBe(TENANT_DB)
  })

  test("rejects token counts above the cap", async () => {
    const response = await post({ ...baseBody, inputTokens: 10_000_001 })
    expect(response.status).toBe(400)
    expect(insertedRows).toHaveLength(0)
  })

  test("persists session_id and request_id on token_usage_event for Session Observability", async () => {
    const body = {
      modelId: "gpt-4o",
      providerId: "openai",
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      sessionId: SESSION_ID,
      requestId: "req-abc",
    }

    const response = await POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(body),
      }),
      params: { userId: USER_IDP },
    } as never)

    expect(response.status).toBe(202)
    expect(insertedRows).toHaveLength(1)
    expect(insertedRows[0]?.sessionId).toBe(SESSION_ID)
    expect(insertedRows[0]?.traceId).toBe("req-abc")
    expect(insertedRows[0]?.tenantId).toBe(TENANT_DB)
    expect(insertedRows[0]?.userId).toBe(USER_DB)
    expect(dailyUpserts).toHaveLength(1)
  })

  test("persists duration_ms as latencyMs on token_usage_event", async () => {
    const body = {
      modelId: "gpt-4o",
      providerId: "openai",
      inputTokens: 10,
      outputTokens: 20,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      sessionId: SESSION_ID,
      requestId: "req-latency",
      durationMs: 1842,
    }

    const response = await POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(body),
      }),
      params: { userId: USER_IDP },
    } as never)

    expect(response.status).toBe(202)
    expect(insertedRows[0]?.latencyMs).toBe(1842)
  })

  test("persists agent_id on usage when integration agent resolves", async () => {
    const body = {
      modelId: "gpt-4o",
      providerId: "openai",
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      agentId: AGENT_ID,
    }

    const response = await POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(body),
      }),
      params: { userId: USER_IDP },
    } as never)

    expect(response.status).toBe(202)
    expect(mockResolveIntegrationAgentForUsage).toHaveBeenCalledWith({
      tenantId: TENANT_DB,
      userId: USER_DB,
      agentId: AGENT_ID,
    })
    expect(insertedRows[0]?.agentId).toBe(AGENT_ID)
    expect(dailyUpserts[0]?.agentId).toBe(AGENT_ID)
  })

  test("returns 403 when agent_id does not belong to tenant user", async () => {
    const foreignAgentId = "00000000-0000-4000-8000-000000000099"
    const body = {
      modelId: "gpt-4o",
      providerId: "openai",
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      agentId: foreignAgentId,
    }

    const response = await POST({
      request: new Request("http://localhost", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify(body),
      }),
      params: { userId: USER_IDP },
    } as never)

    expect(response.status).toBe(403)
    expect(insertedRows).toHaveLength(0)
    expect(dailyUpserts).toHaveLength(0)
  })
})
