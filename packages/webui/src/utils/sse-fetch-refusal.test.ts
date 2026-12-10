import { afterEach, describe, expect, it } from "bun:test"
import { fetchSse } from "./sse-fetch"
import { GatewayRefusalError, PROVIDER_REQUEST_REJECTED_MESSAGE, referencedFailureDelta } from "./gateway-refusal"
import { MODEL_IMAGE_INPUT_NOTICE } from "./model-attachment-support"
import { codeFromError, messageFromError } from "./gateway-error-message"
import { nativeGatewayFrameToDelta } from "./parse-native-gateway-sse"
import { QuotaExceededError } from "./quota-error"

const TERMINAL = { terminalEvents: ["turn.finished", "turn.failed"] } as const
const REQUEST_ID = "019a1b2c-3d4e-7f00-8a00-000000000002"
const RAW_PROVIDER_TEXT =
  "Model accounts/fireworks/models/glm-5p3 does not support image input at https://api.fireworks.ai"

const realFetch = globalThis.fetch

function stubFetch(response: Response): void {
  globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
}

afterEach(() => {
  globalThis.fetch = realFetch
})

async function refusalFrom(response: Response): Promise<unknown> {
  stubFetch(response)
  return fetchSse(
    "https://gateway.test/api/v1/sessions/s/turns",
    { method: "POST" },
    () => {},
    new AbortController().signal,
    TERMINAL,
  ).catch((error: unknown) => error)
}

describe("fetchSse closed refusals", () => {
  it("shows the model input refusal in plain words", async () => {
    const error = await refusalFrom(
      new Response(JSON.stringify({ error: { message: RAW_PROVIDER_TEXT } }), {
        status: 422,
        headers: { "x-ellmgate-error-code": "model_image_input_unsupported", "x-request-id": REQUEST_ID },
      }),
    )
    expect(error).toBeInstanceOf(GatewayRefusalError)
    expect(messageFromError(error)).toBe(MODEL_IMAGE_INPUT_NOTICE)
  })

  it("shows a provider rejection with only the request id and never the provider's text", async () => {
    const error = await refusalFrom(
      new Response(JSON.stringify({ error: { message: RAW_PROVIDER_TEXT } }), {
        status: 400,
        headers: { "x-ellmgate-error-code": "provider_request_rejected", "x-request-id": REQUEST_ID },
      }),
    )
    const message = messageFromError(error)
    expect(message).toBe(`${PROVIDER_REQUEST_REJECTED_MESSAGE} Reference: ${REQUEST_ID}`)
    expect(message).not.toContain("fireworks")
  })

  it("reports the request id of a streamed reply so a failure frame can name it", async () => {
    stubFetch(
      new Response(
        'event: turn.failed\ndata: {"code":"provider_rejected","message":"The model provider rejected this request."}\n\n',
        { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": REQUEST_ID } },
      ),
    )
    const seen: string[] = []
    const deltas: unknown[] = []
    await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      (evt) => deltas.push(referencedFailureDelta(nativeGatewayFrameToDelta(evt), seen[0])),
      new AbortController().signal,
      { ...TERMINAL, onRequestId: (id) => seen.push(id ?? "") },
    )
    expect(seen).toEqual([REQUEST_ID])
    expect(deltas).toEqual([
      {
        type: "error",
        message: `${PROVIDER_REQUEST_REJECTED_MESSAGE} Reference: ${REQUEST_ID}`,
        code: "provider_rejected",
      },
    ])
  })
})

describe("fetchSse admin console control refusals", () => {
  it("names the quota that was exceeded and when it resets on a 429 quota refusal", async () => {
    const error = await refusalFrom(
      new Response(
        JSON.stringify({
          error: {
            code: "quota_exceeded",
            message: "server text",
            status: 429,
            details: { limit: { name: "Engineering", kind: "tokens", blockedUntil: "2026-12-01T00:00:00Z" } },
          },
        }),
        { status: 429, headers: { "x-ellmgate-error-code": "quota_exceeded", "content-type": "application/json" } },
      ),
    )
    expect(error).toBeInstanceOf(QuotaExceededError)
    expect(messageFromError(error)).toBe(
      'Usage limit reached: the "Engineering" token limit has been exceeded. It resets at 2026-12-01 00:00 UTC.',
    )
  })

  const SERVER_TEXT = "Matched internal rule 7 for project-falcon"

  function refusedWith(code: string, status: number): Response {
    return new Response(JSON.stringify({ error: { code, message: SERVER_TEXT, status } }), {
      status,
      headers: { "x-ellmgate-error-code": code, "content-type": "application/json", "retry-after": "30" },
    })
  }

  const TOOL_REFUSED =
    "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it."
  const RATE_LIMITED = "Your organisation's rate limit was reached. Wait a minute, then try again."

  const POLICY_REFUSALS: ReadonlyArray<readonly [string, number, string]> = [
    ["rate_limited", 429, RATE_LIMITED],
    ["rate_limit_exceeded", 429, RATE_LIMITED],
    ["provider_rate_limited", 429, "The AI provider is limiting requests. Wait a minute, then try again."],
    [
      "budget_exceeded",
      429,
      "Your organisation's budget for this period has been used up. Ask your administrator to raise it.",
    ],
    ["model_not_available", 400, "Your organisation does not allow this model for you. Choose another model."],
    ["policy_blocked", 403, "Blocked by your organisation's policy."],
    ["mcp_tool_denied", 403, TOOL_REFUSED],
    ["mcp_definition_drift", 403, TOOL_REFUSED],
    ["mcp_gate_required", 403, TOOL_REFUSED],
    ["tool_not_allowed", 403, TOOL_REFUSED],
    [
      "advisor_blocked",
      422,
      "Your organisation's Advisor blocked a risky tool call in this reply. Change the request and try again.",
    ],
    [
      "advisor_unavailable",
      503,
      "Your organisation's Advisor could not review a tool call in this reply, so it was not run. Try again shortly.",
    ],
    [
      "web_access_denied",
      403,
      "Your organisation's web access policy blocked an address this turn needed. Ask your administrator if you need it.",
    ],
    [
      "prompt_too_large_for_policy",
      400,
      "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts.",
    ],
    [
      "dlp_blocked",
      422,
      "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
    ],
    [
      "attachments_disabled",
      403,
      "Your organisation's attachment policy does not allow attachments. Remove them and try again.",
    ],
    [
      "attachment_type_not_allowed",
      422,
      "Your organisation's attachment policy does not allow this file type. Remove it or attach a different file.",
    ],
    [
      "attachment_limit_exceeded",
      413,
      "The attachments are larger, or more numerous, than your organisation's attachment policy allows. Remove some and try again.",
    ],
    [
      "mcp_tool_timeout",
      504,
      "An MCP tool did not answer within the time its server allows. Try again, or ask your administrator to check the server.",
    ],
  ]

  for (const [code, status, text] of POLICY_REFUSALS) {
    it("names the organisation control on a " + code + " refusal and never shows the server text", async () => {
      const error = await refusalFrom(refusedWith(code, status))
      expect(codeFromError(error)).toBe(code)
      expect(messageFromError(error)).toBe(text)
      expect(messageFromError(error)).not.toContain(SERVER_TEXT)
    })
  }

  it("shows a safe generic message for a refusal code this app does not know yet", async () => {
    const forbidden = await refusalFrom(refusedWith("client_tool_not_allowed", 403))
    expect(codeFromError(forbidden)).toBeNull()
    expect(messageFromError(forbidden)).toBe("Chat request failed. Please try again.")
    const rejected = await refusalFrom(refusedWith("new_policy_refusal", 400))
    expect(messageFromError(rejected)).toBe(
      "The request was rejected. Check MCP integrations, model selection, and attachments, then try again.",
    )
    expect(messageFromError(rejected)).not.toContain(SERVER_TEXT)
  })
})
