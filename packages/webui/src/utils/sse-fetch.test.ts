import { afterEach, describe, expect, it } from "bun:test"
import { fetchSse } from "./sse-fetch"
import { GatewayFailureError } from "./gateway-failure"
import { codeFromError, messageFromError } from "./gateway-error-message"

const TERMINAL = { terminalEvents: ["turn.finished", "turn.failed"] } as const
const FINISHED = 'event: turn.finished\ndata: {"finishReason":"stop"}\n\n'

const realFetch = globalThis.fetch

function stubFetch(response: Response): void {
  globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
}

afterEach(() => {
  globalThis.fetch = realFetch
})

describe("fetchSse error mapping", () => {
  it("raises the overflow code when the gateway marks a context overflow", async () => {
    stubFetch(
      new Response(JSON.stringify({ error: "too long", code: "context_length_exceeded" }), {
        status: 400,
        headers: { "x-ellmgate-error-code": "context_length_exceeded" },
      }),
    )
    await expect(
      fetchSse(
        "https://gateway.test/api/v1/chat",
        { method: "POST" },
        () => {},
        new AbortController().signal,
        TERMINAL,
      ),
    ).rejects.toThrow("context_length_exceeded")
  })

  it("keeps the generic status error for other failures", async () => {
    stubFetch(new Response("{}", { status: 400 }))
    await expect(
      fetchSse(
        "https://gateway.test/api/v1/chat",
        { method: "POST" },
        () => {},
        new AbortController().signal,
        TERMINAL,
      ),
    ).rejects.toThrow("sse_http_400")
  })

  it("delivers the named compaction event to the caller", async () => {
    stubFetch(
      new Response(
        `event: session.context.compacted\ndata: {"message":"Earlier messages were summarised to make room."}\n\n${FINISHED}`,
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      ),
    )
    const events: Array<{ event: string; data: string }> = []
    await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST" },
      (evt) => events.push(evt),
      new AbortController().signal,
      TERMINAL,
    )
    expect(events).toEqual([
      {
        event: "session.context.compacted",
        data: '{"message":"Earlier messages were summarised to make room."}',
        id: "",
      },
      { event: "turn.finished", data: '{"finishReason":"stop"}', id: "" },
    ])
  })
})

describe("fetchSse trace propagation", () => {
  function captureHeaders(): { headers: Headers | null } {
    const seen: { headers: Headers | null } = { headers: null }
    globalThis.fetch = Object.assign(
      async (_url: string | URL | Request, init?: RequestInit) => {
        seen.headers = new Headers(init?.headers)
        return new Response(FINISHED, { status: 200, headers: { "content-type": "text/event-stream" } })
      },
      { preconnect: realFetch.preconnect },
    )
    return seen
  }

  it("attaches a fresh W3C traceparent so the gateway joins the trace", async () => {
    const seen = captureHeaders()
    await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      TERMINAL,
    )
    expect(seen.headers?.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
  })

  it("keeps a valid caller-supplied traceparent and replaces an invalid one", async () => {
    const supplied = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    const seen = captureHeaders()
    await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST", headers: { traceparent: supplied } },
      () => {},
      new AbortController().signal,
      TERMINAL,
    )
    expect(seen.headers?.get("traceparent")).toBe(supplied)

    const replaced = captureHeaders()
    await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST", headers: { traceparent: "garbage" } },
      () => {},
      new AbortController().signal,
      TERMINAL,
    )
    expect(replaced.headers?.get("traceparent")).not.toBe("garbage")
  })
})

async function failureCodeOf(run: Promise<void>): Promise<string> {
  try {
    await run
  } catch (error) {
    if (error instanceof GatewayFailureError) return error.code
    throw error
  }
  throw new Error("expected the stream to fail")
}

function chat(signal = new AbortController().signal, options = {}): Promise<void> {
  return fetchSse("https://gateway.test/api/v1/chat", { method: "POST" }, () => {}, signal, { ...TERMINAL, ...options })
}

function streamOf(text: string): Response {
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } })
}

async function eventsOf(text: string): Promise<Array<{ event: string; data: string; id: string }>> {
  stubFetch(streamOf(text))
  const events: Array<{ event: string; data: string; id: string }> = []
  await fetchSse(
    "https://gateway.test/api/v1/chat",
    { method: "POST" },
    (evt) => events.push(evt),
    new AbortController().signal,
    TERMINAL,
  )
  return events
}

describe("fetchSse stream framing", () => {
  it("parses CR and CRLF framed streams with ids", async () => {
    const events = await eventsOf(
      'id: 1\revent: turn.text.appended\rdata: {"content":"a"}\r\rid: 2\r\nevent: turn.finished\r\ndata: {}\r\n\r\n',
    )
    expect(events).toEqual([
      { event: "turn.text.appended", data: '{"content":"a"}', id: "1" },
      { event: "turn.finished", data: "{}", id: "2" },
    ])
  })

  it("treats a stream that ends without its terminal event as truncated", async () => {
    stubFetch(streamOf('event: turn.text.appended\ndata: {"content":"a"}\n\n'))
    expect(await failureCodeOf(chat())).toBe("gateway_truncated")
  })

  it("never dispatches an unterminated final frame", async () => {
    stubFetch(streamOf('event: turn.finished\ndata: {"finishReason":"stop"}'))
    expect(await failureCodeOf(chat())).toBe("gateway_truncated")
  })

  it("refuses a success reply that is not an event stream", async () => {
    stubFetch(new Response(FINISHED, { status: 200, headers: { "content-type": "application/json" } }))
    expect(await failureCodeOf(chat())).toBe("gateway_protocol")
  })

  it("refuses a line longer than the cap but drains many short frames in one chunk", async () => {
    const many = Array.from(
      { length: 200 },
      (_, index) => `event: turn.text.appended\ndata: {"content":"${index}"}\n\n`,
    ).join("")
    stubFetch(streamOf(`${many}${FINISHED}`))
    await chat(undefined, { maxBufferBytes: 64 })
    stubFetch(streamOf(`data: ${"x".repeat(200)}`))
    expect(await failureCodeOf(chat(undefined, { maxBufferBytes: 64 }))).toBe("gateway_protocol")
  })

  it("stops reading after the terminal event", async () => {
    const events = await eventsOf(`${FINISHED}event: turn.text.appended\ndata: {"content":"late"}\n\n`)
    expect(events.map((evt) => evt.event)).toEqual(["turn.finished"])
  })
})

describe("fetchSse gateway failures", () => {
  it("reports a provider timeout with its fixed message", async () => {
    stubFetch(new Response("{}", { status: 504, headers: { "x-ellmgate-error-code": "provider_timeout" } }))
    expect(await failureCodeOf(chat())).toBe("provider_timeout")
  })

  it("reports a prompt blocked by content policy (422) with its fixed message", async () => {
    stubFetch(new Response("{}", { status: 422, headers: { "x-ellmgate-error-code": "content_policy_blocked" } }))
    const failure = await chat().catch((error: unknown) => error)
    expect(codeFromError(failure)).toBe("content_policy_blocked")
    expect(messageFromError(failure)).toBe(
      "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
    )
  })

  it("reports an organisation rate limit (429) with its fixed message and keeps the code", async () => {
    stubFetch(
      new Response('{"error":{"code":"rate_limited","message":"Too many requests","status":429}}', {
        status: 429,
        headers: { "x-ellmgate-error-code": "rate_limited", "retry-after": "60" },
      }),
    )
    const failure = await chat().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayFailureError)
    expect(codeFromError(failure)).toBe("rate_limited")
    expect(messageFromError(failure)).toBe("Your organisation's rate limit was reached. Wait a minute, then try again.")
  })

  it("reports a tool the organisation does not allow (403) with its fixed message", async () => {
    stubFetch(new Response("{}", { status: 403, headers: { "x-ellmgate-error-code": "mcp_tool_denied" } }))
    const failure = await chat().catch((error: unknown) => error)
    expect(codeFromError(failure)).toBe("mcp_tool_denied")
    expect(messageFromError(failure)).toBe(
      "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it.",
    )
  })

  it("tells an untrusted sign-in apart from an expired one", async () => {
    stubFetch(new Response("{}", { status: 401, headers: { "x-ellmgate-error-code": "token_untrusted" } }))
    expect(await failureCodeOf(chat())).toBe("token_untrusted")
    stubFetch(new Response("{}", { status: 401, headers: { "x-ellmgate-error-code": "token_expired" } }))
    expect(await failureCodeOf(chat())).toBe("token_expired")
  })

  it("gives up waiting for response headers instead of hanging", async () => {
    globalThis.fetch = Object.assign(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      { preconnect: realFetch.preconnect },
    )
    expect(await failureCodeOf(chat(undefined, { responseTimeoutMs: 20 }))).toBe("gateway_no_response")
  })

  it("does not let keep-alive comments hide a stalled stream", async () => {
    const encoder = new TextEncoder()
    let timer: ReturnType<typeof setInterval> | undefined
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => controller.enqueue(encoder.encode(":\n\n")), 5)
      },
      cancel() {
        clearInterval(timer)
      },
    })
    stubFetch(new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }))
    try {
      expect(await failureCodeOf(chat(undefined, { frameIdleTimeoutMs: 60 }))).toBe("gateway_stalled")
    } finally {
      clearInterval(timer)
    }
  })

  it("reports a network failure as a lost connection", async () => {
    globalThis.fetch = Object.assign(
      async () => {
        throw new TypeError("Failed to fetch")
      },
      { preconnect: realFetch.preconnect },
    )
    expect(await failureCodeOf(chat())).toBe("gateway_unreachable")
  })

  it("closes the connection when it gives up on a stalled stream", async () => {
    const encoder = new TextEncoder()
    let timer: ReturnType<typeof setInterval> | undefined
    let fetchSignal: AbortSignal | undefined
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => controller.enqueue(encoder.encode(":\n\n")), 5)
      },
      cancel() {
        clearInterval(timer)
      },
    })
    globalThis.fetch = Object.assign(
      async (_url: string | URL | Request, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
      },
      { preconnect: realFetch.preconnect },
    )
    try {
      expect(await failureCodeOf(chat(undefined, { frameIdleTimeoutMs: 60 }))).toBe("gateway_stalled")
      expect(fetchSignal?.aborted).toBe(true)
    } finally {
      clearInterval(timer)
    }
  })

  it("reports a connection that drops mid-stream as a lost connection", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError("network error"))
      },
    })
    stubFetch(new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }))
    expect(await failureCodeOf(chat())).toBe("gateway_unreachable")
  })

  it("still lets the caller cancel without reporting a failure code", async () => {
    globalThis.fetch = Object.assign(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        }),
      { preconnect: realFetch.preconnect },
    )
    const controller = new AbortController()
    const run = chat(controller.signal)
    controller.abort()
    await expect(run).rejects.toThrow("aborted")
  })
})

describe("fetchSse attachment notice", () => {
  it("reports how many earlier files the gateway left out of the request", async () => {
    stubFetch(
      new Response(FINISHED, {
        status: 200,
        headers: { "content-type": "text/event-stream", "x-ellmgate-attachments-omitted": "2" },
      }),
    )
    const omitted: number[] = []
    await fetchSse("https://gateway.test/api/v1/chat", { method: "POST" }, () => {}, new AbortController().signal, {
      ...TERMINAL,
      onAttachmentsOmitted: (count) => omitted.push(count),
    })
    expect(omitted).toEqual([2])
  })
})
