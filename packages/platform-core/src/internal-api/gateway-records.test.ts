import { describe, expect, test } from "bun:test"
import { GatewayRecordsApi } from "./gateway-records"

const span = {
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  spanId: "00f067aa0ba902b7",
  name: "chat.request",
  startedAt: "2026-11-17T01:30:00.250Z",
  endedAt: "2026-11-17T01:30:01Z",
  status: "ok",
  attributes: {
    requestId: "22222222-2222-4222-8222-222222222222",
    outcome: "success",
    modelId: "gpt-5",
    providerId: "openai",
    promptTokens: 12,
    completionTokens: 3,
    measurementSource: "reported",
    attachmentCount: 0,
  },
}

describe("GatewayRecordsApi.TraceSpan", () => {
  test("reads a span with its window and closed attributes", () => {
    const parsed = GatewayRecordsApi.TraceSpan.parse(span)
    expect(parsed.startedAt).toBe("2026-11-17T01:30:00.250Z")
    expect(parsed.attributes).toMatchObject({ modelId: "gpt-5" })
  })

  test("reads an internal span that carries only the request and outcome", () => {
    const attributes = { requestId: span.attributes.requestId, outcome: "error" }
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, attributes }).success).toBe(true)
  })

  test("refuses the old window names", () => {
    const { startedAt, endedAt, ...rest } = span
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...rest, startTime: startedAt, endTime: endedAt }).success).toBe(
      false,
    )
  })

  test("refuses offsets and free text in the window", () => {
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, startedAt: "2026-11-17T01:30:00+10:00" }).success).toBe(
      false,
    )
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, endedAt: "yesterday" }).success).toBe(false)
  })

  test("refuses snake_case and unknown attribute keys", () => {
    const snake = { request_id: span.attributes.requestId, outcome: "success" }
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, attributes: snake }).success).toBe(false)
    const extra = { ...span.attributes, prompt: "secret" }
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, attributes: extra }).success).toBe(false)
  })

  test("refuses a partial model attribute set and an unknown outcome", () => {
    const partial = { requestId: span.attributes.requestId, outcome: "success", modelId: "gpt-5" }
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, attributes: partial }).success).toBe(false)
    const outcome = { ...span.attributes, outcome: "maybe" }
    expect(GatewayRecordsApi.TraceSpan.safeParse({ ...span, attributes: outcome }).success).toBe(false)
  })
})
