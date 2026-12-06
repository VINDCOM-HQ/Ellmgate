import { afterEach, describe, expect, it } from "bun:test"
import { DLP_REDACTIONS_HEADER, redactionNoticeFrom, redactionNoticeText } from "./dlp-notice"
import { fetchSse } from "./sse-fetch"
import { codeFromError, messageFromError } from "./gateway-error-message"

const headers = (value?: string) => {
  const h = new Headers()
  if (value !== undefined) h.set(DLP_REDACTIONS_HEADER, value)
  return h
}

describe("redactionNoticeFrom", () => {
  it("reads the count the gateway reported", () => {
    expect(redactionNoticeFrom(headers("3"))).toBe(3)
  })

  it("is absent when the gateway redacted nothing", () => {
    expect(redactionNoticeFrom(headers())).toBeNull()
    expect(redactionNoticeFrom(headers("0"))).toBeNull()
  })

  it("refuses a malformed header rather than trusting it", () => {
    for (const bad of ["", "   ", "abc", "-2", "1.5", "1e3", "9999999999999999999999"]) {
      expect(redactionNoticeFrom(headers(bad))).toBeNull()
    }
  })
})

describe("redactionNoticeText", () => {
  it("reads naturally for one item", () => {
    expect(redactionNoticeText(1)).toBe("1 sensitive value was redacted before this reached the model.")
  })

  it("reads naturally for several", () => {
    expect(redactionNoticeText(4)).toBe("4 sensitive values were redacted before this reached the model.")
  })
})

describe("fetchSse DLP redaction notice", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  async function noticesFor(response: Response): Promise<string[]> {
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
    const notices: string[] = []
    await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      {
        terminalEvents: ["turn.finished", "turn.failed"],
        onRedactionNotice: (count) => notices.push(redactionNoticeText(count)),
      },
    ).catch(() => undefined)
    return notices
  }

  it("tells the user how many values the gateway redacted on an accepted turn", async () => {
    const notices = await noticesFor(
      new Response('event: turn.finished\ndata: {"finishReason":"stop"}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream", [DLP_REDACTIONS_HEADER]: "2" },
      }),
    )
    expect(notices).toEqual(["2 sensitive values were redacted before this reached the model."])
  })

  it("shows the data protection wording and no redaction notice when a turn is blocked as dlp_blocked", async () => {
    const response = new Response("{}", {
      status: 422,
      headers: { "x-ellmgate-error-code": "dlp_blocked", [DLP_REDACTIONS_HEADER]: "1" },
    })
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
    const notices: string[] = []
    const failure = await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      {
        terminalEvents: ["turn.finished", "turn.failed"],
        onRedactionNotice: (count) => notices.push(redactionNoticeText(count)),
      },
    ).catch((error: unknown) => error)
    expect(notices).toEqual([])
    expect(codeFromError(failure)).toBe("dlp_blocked")
    expect(messageFromError(failure)).toBe(
      "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
    )
  })

  it("shows the data protection wording for the envelope the gateway sends when a prompt is blocked", async () => {
    const response = new Response(
      JSON.stringify({
        error: {
          code: "dlp_blocked",
          message:
            "A credential or secret was found, so your organisation's data protection policy blocked this message.",
          status: 422,
        },
      }),
      { status: 422, headers: { "x-ellmgate-error-code": "dlp_blocked" } },
    )
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
    const failure = await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      { terminalEvents: ["turn.finished", "turn.failed"] },
    ).catch((error: unknown) => error)
    expect(codeFromError(failure)).toBe("dlp_blocked")
    expect(messageFromError(failure)).toBe(
      "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
    )
  })

  it("shows no redaction notice on a refused turn", async () => {
    const notices = await noticesFor(
      new Response("{}", {
        status: 422,
        headers: { "x-ellmgate-error-code": "content_policy_blocked", [DLP_REDACTIONS_HEADER]: "2" },
      }),
    )
    expect(notices).toEqual([])
  })
})
