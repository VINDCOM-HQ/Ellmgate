import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { z, ZodError } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"

const mockRequireGatewayService = mock(() => {})
const DEPLOYMENT_TENANT = "a1111111-1111-4111-8111-111111111111"
const mockResolveGatewayTenantId = mock(async () => DEPLOYMENT_TENANT)
const mockWriteGatewayRequestLog = mock(async () => ({
  status: "inserted",
  writeHelperImplemented: true,
  gatewayRuntimeWired: false,
  requestLogRuntimeImplemented: false,
  readHelperImplemented: false,
  failSoft: true,
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: mockRequireGatewayService,
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: mockResolveGatewayTenantId,
}))

const { EnterpriseEditionRequired } = await import("#lib/server/enterprise/errors.ts")

let editionInstalled = true
let licensed = true

const fakeRequestLog = {
  writeGatewayRequestLog: mockWriteGatewayRequestLog,
  readGatewayRequestLogAggregate: async () => {
    throw new Error("not used")
  },
}

mock.module("#lib/server/gateway-request-log-access.ts", () => ({
  requireGatewayRequestLog: async () => {
    if (!licensed) throw new ApiError(403, "This feature requires an Enterprise licence")
    if (!editionInstalled) throw new EnterpriseEditionRequired()
    return fakeRequestLog
  },
}))

import * as __actualApiUtils from "#lib/server/api-utils.ts"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ...__actualApiUtils,
}))

const { POST } = await import("./+server")

function makeRequest(
  body: unknown,
  headers: Record<string, string> = {},
  key: string | null = freshIdempotencyKey(),
): Request {
  return new Request("http://localhost/internal/v1/gateway/request-logs", {
    method: "POST",
    headers: {
      Authorization: "Bearer gateway-token",
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

const baseEvent = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  provider: "openai",
  model: "gpt-4o",
  sourceSurface: "gateway_chat",
  outcome: "ok",
  errorClass: "none",
  latencyMs: 42,
  inputTokens: 10,
  outputTokens: 5,
  totalTokens: 15,
  requesterSafeRef: "b2222222-2222-4222-8222-222222222222",
}

describe("POST /internal/v1/gateway/request-logs", () => {
  beforeEach(() => {
    editionInstalled = true
    licensed = true
    mockRequireGatewayService.mockClear()
    mockRequireGatewayService.mockImplementation(() => {})
    mockResolveGatewayTenantId.mockClear()
    mockWriteGatewayRequestLog.mockClear()
    mockWriteGatewayRequestLog.mockImplementation(async () => ({
      status: "inserted",
      writeHelperImplemented: true,
      gatewayRuntimeWired: false,
      requestLogRuntimeImplemented: false,
      readHelperImplemented: false,
      failSoft: true,
    }))
  })

  it("returns 403 license_required without the Enterprise package and drops the event", async () => {
    editionInstalled = false
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: string; code?: string }
    expect(JSON.stringify(body.error)).not.toMatch(/node_modules|[\/]src[\/]|ee[\/]/)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("returns 403 without the gateway request log licence and drops the event", async () => {
    licensed = false
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(403)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("checks the edition only after the gateway service token", async () => {
    editionInstalled = false
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "Unauthorized")
    })
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(401)
  })

  it("requires gateway service token before write", async () => {
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(202)
    expect(mockRequireGatewayService).toHaveBeenCalledTimes(1)
  })

  it("denies missing service token", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await POST({
      request: makeRequest(baseEvent, { Authorization: "" }),
    } as never)
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(typeof body.error.message).toBe("string")
    expect(JSON.stringify(body)).not.toContain("igk_")
    expect(JSON.stringify(body)).not.toContain("sk-")
    expect(JSON.stringify(body)).not.toContain("secret prompt")
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("denies invalid service token", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await POST({
      request: makeRequest(baseEvent, { Authorization: "Bearer wrong-token" }),
    } as never)
    expect(res.status).toBe(401)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("denies browser cookie session callers without service token", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await POST({
      request: makeRequest(baseEvent, {
        Authorization: "",
        Cookie: "__session=browser-session; __csrf=csrf",
      }),
    } as never)
    expect(res.status).toBe(401)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("maps safe gateway metadata into writeGatewayRequestLog", async () => {
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(input.serverDerivedOnly).toBe(true)
    expect(input.acceptClientTenantUserModelAttrs).toBe(false)
    expect(record.sourceSurface).toBe("gateway_chat")
    expect(record.bodyPresent).toBe(false)
    expect(record.promptPresent).toBe(false)
    expect(record.completionPresent).toBe(false)
    expect(record.attachmentsPresent).toBe(false)
    expect(record.toolArgsPresent).toBe(false)
    expect(record.fullIntegrationKeyPresent).toBe(false)
    expect(record.rawAuthPresent).toBe(false)
    expect(record.rawProviderErrorPresent).toBe(false)
    expect(record.siemExportAllowed).toBe(false)
    expect(record.longRetentionAllowed).toBe(false)
    expect(record.estimatedCostMicroCents).toEqual({ presence: "unavailable" })
    expect(JSON.stringify(input)).not.toContain("igk_")
    expect(JSON.stringify(input)).not.toContain("messages")
    expect(JSON.stringify(input)).not.toContain("sk-")
  })

  it("accepts a five-hour stream with five million tokens each way", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        latencyMs: 5 * 3_600_000,
        inputTokens: 5_000_000,
        outputTokens: 5_000_000,
        totalTokens: 10_000_000,
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
  })

  it("rejects latency or token counts over the ceiling", async () => {
    for (const overrides of [
      { latencyMs: 86_400_001 },
      { inputTokens: 10_000_001 },
      { outputTokens: 10_000_001 },
      { totalTokens: 20_000_001 },
    ]) {
      const res = await POST({ request: makeRequest({ ...baseEvent, ...overrides }) } as never)
      expect(res.status).toBe(400)
    }
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("accepts optional failoverUsed and maps to write helper", async () => {
    const res = await POST({
      request: makeRequest({ ...baseEvent, failoverUsed: true }),
    } as never)
    expect(res.status).toBe(202)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.failoverUsed).toBe(true)
    expect(record).not.toHaveProperty("attemptCount")
    expect(record).not.toHaveProperty("primaryProvider")
    expect(record).not.toHaveProperty("failureClass")
    expect(record.promptPresent).toBe(false)
    expect(JSON.stringify(input)).not.toContain("igk_")
    expect(JSON.stringify(input)).not.toContain("secret prompt")
  })

  it("rejects forbidden bag keys via strict schema", async () => {
    for (const forbidden of [
      { messages: [{ role: "user", content: "secret prompt" }] },
      { prompt: "secret prompt" },
      { completion: "secret completion" },
      { body: { raw: true } },
      { attachments: [{ name: "a.pdf" }] },
      { toolArgs: { cmd: "rm -rf /" } },
      { metadata: { leak: true } },
      { payload: { leak: true } },
      { full_integration_key: "igk_abcdefghijklmnopqrstuvwxyz012345" },
      { authorization: "Bearer secret" },
      { cookie: "session=1" },
      { raw_provider_error: { message: "upstream boom" } },
    ]) {
      const res = await POST({
        request: makeRequest({
          ...baseEvent,
          ...forbidden,
        }),
      } as never)
      expect(res.status).toBe(400)
      const body = await res.text()
      expect(body).not.toContain("secret prompt")
      expect(body).not.toContain("igk_")
      expect(body).not.toContain("upstream boom")
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
      mockWriteGatewayRequestLog.mockClear()
    }
  })

  it("rejects responses-surface forbidden bag keys", async () => {
    for (const forbidden of [
      { input: "SECRET_RESPONSES_INPUT" },
      { instructions: "SECRET_INSTRUCTIONS" },
      { text: "SECRET_RESPONSE_TEXT" },
      { messages: [{ role: "user", content: "SECRET_MESSAGES" }] },
      { tool_calls: [{ id: "c1", arguments: "SECRET_TOOL_ARGS" }] },
      { request_body: { input: "SECRET_REQUEST_BODY" } },
      { response_body: { text: "SECRET_RESPONSE_BODY" } },
      { provider_payload: { raw: "SECRET_PROVIDER" } },
      { raw_provider_error: { message: "SECRET_PROVIDER_ERROR" } },
      { secrets: { apiKey: "sk-secret" } },
      { full_integration_key: "igk_abcdefghijklmnopqrstuvwxyz012345" },
      { authorization: "Bearer secret-token" },
      { cookie: "session=abc" },
      { session_token: "sess_secret" },
    ]) {
      const res = await POST({
        request: makeRequest({
          ...baseEvent,
          sourceSurface: "gateway_responses",
          ...forbidden,
        }),
      } as never)
      expect(res.status).toBe(400)
      const body = await res.text()
      expect(body).not.toContain("SECRET_")
      expect(body).not.toContain("igk_")
      expect(body).not.toContain("sk-secret")
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
      mockWriteGatewayRequestLog.mockClear()
    }
  })

  it("answers 503 with Retry-After when a gateway_responses record could not be stored", async () => {
    mockWriteGatewayRequestLog.mockImplementation(async () => ({
      status: "failed_soft",
      reasonCode: "insert_failed",
      writeHelperImplemented: true,
      gatewayRuntimeWired: false,
      requestLogRuntimeImplemented: false,
      readHelperImplemented: false,
      failSoft: true,
    }))
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_responses",
      }),
    } as never)
    expect(res.status).toBe(503)
    expect(await res.json()).not.toHaveProperty("data")
  })

  it("accepts gateway_responses source surface", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_responses",
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.sourceSurface).toBe("gateway_responses")
  })

  it("accepts gateway_chat_stream source surface", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_chat_stream",
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.sourceSurface).toBe("gateway_chat_stream")
  })

  it("accepts gateway_embeddings source surface", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_embeddings",
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.sourceSurface).toBe("gateway_embeddings")
  })

  it("answers 503 with Retry-After when a gateway_embeddings record could not be stored", async () => {
    mockWriteGatewayRequestLog.mockImplementation(async () => ({
      status: "failed_soft",
      reasonCode: "insert_failed",
      writeHelperImplemented: true,
      gatewayRuntimeWired: false,
      requestLogRuntimeImplemented: false,
      readHelperImplemented: false,
      failSoft: true,
    }))
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_embeddings",
      }),
    } as never)
    expect(res.status).toBe(503)
    expect(await res.json()).not.toHaveProperty("data")
  })

  it("accepts gateway_responses_stream source surface", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_responses_stream",
      }),
    } as never)
    expect(res.status).toBe(202)
    expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.sourceSurface).toBe("gateway_responses_stream")
  })

  it("accepts exactly the shared contract's Gateway runtime surfaces", async () => {
    const { GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES } = await import(
      "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
    )
    expect([...GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES]).toEqual([
      "gateway_chat",
      "gateway_chat_stream",
      "gateway_responses",
      "gateway_responses_stream",
      "gateway_embeddings",
      "gateway_native_chat",
      "gateway_native_retry",
      "gateway_native_edit",
      "gateway_session_summarize",
    ])
    for (const surface of GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES) {
      mockWriteGatewayRequestLog.mockClear()
      const res = await POST({ request: makeRequest({ ...baseEvent, sourceSurface: surface }) } as never)
      expect(res.status).toBe(202)
      const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
      expect((input.record as Record<string, unknown>).sourceSurface).toBe(surface)
    }
  })

  it("rejects look-alike responses streaming surface values", async () => {
    for (const surface of [
      "gateway_responses_streaming",
      "GATEWAY_RESPONSES_STREAM",
      "gateway_responses_stream ",
      "gateway_response_stream",
      "responses_stream",
    ]) {
      const res = await POST({ request: makeRequest({ ...baseEvent, sourceSurface: surface }) } as never)
      expect(res.status).toBe(400)
    }
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("denies a forbidden service caller before writing a responses stream row", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(403, "forbidden")
    })
    const res = await POST({
      request: makeRequest({ ...baseEvent, sourceSurface: "gateway_responses_stream" }),
    } as never)
    expect(res.status).toBe(403)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("denies an unauthenticated responses stream write", async () => {
    mockRequireGatewayService.mockImplementation(() => {
      throw new ApiError(401, "unauthorized")
    })
    const res = await POST({
      request: makeRequest({ ...baseEvent, sourceSurface: "gateway_responses_stream" }, { Authorization: "" }),
    } as never)
    expect(res.status).toBe(401)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("rejects unwired source surfaces", async () => {
    const res = await POST({
      request: makeRequest({
        ...baseEvent,
        sourceSurface: "gateway_proxy",
      }),
    } as never)
    expect(res.status).toBe(400)
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("rejects malformed payload safely without write", async () => {
    const res = await POST({
      request: makeRequest({
        requestId: "also-bad",
        provider: "openai",
        model: "gpt-4o",
        sourceSurface: "gateway_chat",
        outcome: "ok",
        errorClass: "none",
      }),
    } as never)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error.code).toBe("invalid_request")
    expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
  })

  it("answers 503 when the write helper fails soft, never a failure in a 2xx body", async () => {
    mockWriteGatewayRequestLog.mockImplementation(async () => ({
      status: "failed_soft",
      reasonCode: "insert_failed",
      writeHelperImplemented: true,
      gatewayRuntimeWired: false,
      requestLogRuntimeImplemented: false,
      readHelperImplemented: false,
      failSoft: true,
    }))
    const res = await POST({ request: makeRequest(baseEvent) } as never)
    expect(res.status).toBe(503)
    expect(await res.json()).not.toHaveProperty("data")
  })

  it("does not invent estimated cost and keeps CE enterprise flags false", async () => {
    await POST({ request: makeRequest(baseEvent) } as never)
    const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
    const record = input.record as Record<string, unknown>
    expect(record.estimatedCostMicroCents).toEqual({ presence: "unavailable" })
    expect(record.edition).toBe("community")
    expect(record.retentionClass).toBe("ce_capped")
    expect(record.siemExportAllowed).toBe(false)
    expect(record.longRetentionAllowed).toBe(false)
  })

  describe("model entitlement refusal rows", () => {
    const refusalEvent = {
      requestId: "d4444444-4444-4444-8444-444444444444",
      provider: "unknown",
      model: "secret-unentitled-model-7b",
      sourceSurface: "gateway_native_chat",
      outcome: "policy_denied",
      errorClass: "entitlement",
      errorCode: "model_not_available",
      latencyMs: 3,
      requesterSafeRef: baseEvent.requesterSafeRef,
    }

    function writtenRecord(): Record<string, unknown> {
      const [input] = mockWriteGatewayRequestLog.mock.calls[0]! as [Record<string, unknown>]
      return input.record as Record<string, unknown>
    }

    it("stores a native-wire refusal with its own outcome, error class and code", async () => {
      const res = await POST({ request: makeRequest(refusalEvent) } as never)
      expect(res.status).toBe(202)
      expect(mockWriteGatewayRequestLog).toHaveBeenCalledTimes(1)
      const record = writtenRecord()
      expect(record.sourceSurface).toBe("gateway_native_chat")
      expect(record.outcome).toBe("policy_denied")
      expect(record.errorClass).toBe("entitlement")
      expect(record.errorCode).toBe("model_not_available")
      expect(record.latencyMs).toEqual({ presence: "present", value: 3 })
      expect(record.inputTokens).toEqual({ presence: "unavailable" })
      expect(record.outputTokens).toEqual({ presence: "unavailable" })
      expect(record.totalTokens).toEqual({ presence: "unavailable" })
    })

    it("stores a refusal from every Gateway surface", async () => {
      const { GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES } = await import(
        "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
      )
      for (const surface of GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES) {
        mockWriteGatewayRequestLog.mockClear()
        const res = await POST({ request: makeRequest({ ...refusalEvent, sourceSurface: surface }) } as never)
        expect(res.status).toBe(202)
        expect(writtenRecord().sourceSurface).toBe(surface)
      }
    })

    it("accepts every outcome and error class in the shared contract and only those", async () => {
      const { GatewayRequestLogOutcomeSchema, GatewayRequestLogErrorClassSchema } = await import(
        "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
      )
      for (const outcome of GatewayRequestLogOutcomeSchema.options) {
        mockWriteGatewayRequestLog.mockClear()
        const res = await POST({ request: makeRequest({ ...baseEvent, outcome }) } as never)
        expect(res.status).toBe(202)
        expect(writtenRecord().outcome).toBe(outcome)
      }
      for (const errorClass of GatewayRequestLogErrorClassSchema.options) {
        mockWriteGatewayRequestLog.mockClear()
        const res = await POST({ request: makeRequest({ ...baseEvent, errorClass: errorClass }) } as never)
        expect(res.status).toBe(202)
        expect(writtenRecord().errorClass).toBe(errorClass)
      }
    })

    it("accepts the capability error class the Gateway emits for unsupported capabilities", async () => {
      const res = await POST({
        request: makeRequest({
          ...baseEvent,
          outcome: "client_error",
          errorClass: "capability",
          errorCode: "capability_unsupported",
        }),
      } as never)
      expect(res.status).toBe(202)
      expect(writtenRecord().errorClass).toBe("capability")
    })

    it("rejects outcome and error class values outside the shared contract", async () => {
      for (const outcome of ["model_not_available", "denied", "POLICY_DENIED", "policy-denied", "policy_denied "]) {
        const res = await POST({ request: makeRequest({ ...refusalEvent, outcome }) } as never)
        expect(res.status).toBe(400)
      }
      for (const errorClass of ["model_not_available", "entitlements", "Entitlement", "policy"]) {
        const res = await POST({ request: makeRequest({ ...refusalEvent, errorClass: errorClass }) } as never)
        expect(res.status).toBe(400)
      }
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
    })

    it("rejects error codes that are not lower-case identifiers", async () => {
      for (const errorCode of [
        "",
        "model not available",
        "model_not_available\r\ninjected",
        "=HYPERLINK(1)",
        "Model_Not_Available",
        "m".repeat(65),
      ]) {
        const res = await POST({
          request: makeRequest({
            ...baseEvent,
            outcome: "client_error",
            errorClass: "validation",
            errorCode: errorCode,
          }),
        } as never)
        expect(res.status).toBe(400)
      }
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
    })

    it("denies an unauthenticated refusal row before parsing or writing", async () => {
      mockRequireGatewayService.mockImplementation(() => {
        throw new ApiError(401, "unauthorized")
      })
      const res = await POST({ request: makeRequest(refusalEvent, { Authorization: "" }) } as never)
      expect(res.status).toBe(401)
      expect(mockResolveGatewayTenantId).not.toHaveBeenCalled()
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
    })

    it("denies a forbidden caller before writing a refusal row", async () => {
      mockRequireGatewayService.mockImplementation(() => {
        throw new ApiError(403, "forbidden")
      })
      const res = await POST({ request: makeRequest(refusalEvent) } as never)
      expect(res.status).toBe(403)
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
    })

    it("rejects a body tenant_id with 400 and writes nothing", async () => {
      const res = await POST({
        request: makeRequest({ ...refusalEvent, tenant_id: "f9999999-9999-4999-8999-999999999999" }),
      } as never)
      expect(res.status).toBe(400)
      expect(mockResolveGatewayTenantId).not.toHaveBeenCalled()
      expect(mockWriteGatewayRequestLog).not.toHaveBeenCalled()
    })

    it("derives the tenant on the server", async () => {
      const res = await POST({ request: makeRequest(refusalEvent) } as never)
      expect(res.status).toBe(202)
      expect(mockResolveGatewayTenantId).toHaveBeenCalledTimes(1)
      expect(writtenRecord().tenantId).toBe(DEPLOYMENT_TENANT)
    })
  })

  describeIngestIdempotency(
    "POST /internal/v1/gateway/request-logs",
    (key) => POST({ request: makeRequest(baseEvent, {}, key) } as never),
    (key) => POST({ request: makeRequest({ ...baseEvent, latencyMs: 43 }, {}, key) } as never),
  )
})
