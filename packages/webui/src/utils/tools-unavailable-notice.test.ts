import { afterEach, describe, expect, it } from "bun:test"
import { TOOLS_UNAVAILABLE_HEADER, TOOLS_UNAVAILABLE_TEXT, toolsUnavailableFrom } from "./tools-unavailable-notice"
import { fetchSse } from "./sse-fetch"

function headers(value?: string): Headers {
  return new Headers(value === undefined ? {} : { [TOOLS_UNAVAILABLE_HEADER]: value })
}

describe("tools unavailable notice", () => {
  it("reads the gateway's marker that tools could not be loaded", () => {
    expect(TOOLS_UNAVAILABLE_HEADER).toBe("x-ellmgate-tools-unavailable")
    expect(toolsUnavailableFrom(headers("1"))).toBe(true)
    expect(toolsUnavailableFrom(headers(" 1 "))).toBe(true)
  })

  it("ignores an absent or unexpected value", () => {
    expect(toolsUnavailableFrom(headers())).toBe(false)
    for (const other of ["0", "", "true", "yes", "11", "1, 1"]) {
      expect(toolsUnavailableFrom(headers(other))).toBe(false)
    }
  })

  it("tells the person the reply runs without tools and to try again", () => {
    expect(TOOLS_UNAVAILABLE_TEXT).toBe(
      "Tools are unavailable for this reply because your organisation's tool settings could not be loaded. Try again shortly.",
    )
  })
})

describe("fetchSse tools unavailable", () => {
  const realFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  async function run(extra: Record<string, string>): Promise<string[]> {
    const response = new Response('event: turn.finished\ndata: {"finishReason":"stop","refusalClass":null}\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream", ...extra },
    })
    globalThis.fetch = Object.assign(async () => response, { preconnect: realFetch.preconnect })
    const seen: string[] = []
    await fetchSse(
      "https://gateway.test/api/v1/sessions/s/turns",
      { method: "POST" },
      (event) => seen.push(event.event ?? ""),
      new AbortController().signal,
      {
        terminalEvents: ["turn.finished", "turn.failed"],
        onToolsUnavailable: () => seen.push("tools_unavailable"),
      },
    )
    return seen
  }

  it("passes the reply header on before the stream", async () => {
    expect(await run({ [TOOLS_UNAVAILABLE_HEADER]: "1" })).toEqual(["tools_unavailable", "turn.finished"])
  })

  it("says nothing when the header is absent", async () => {
    expect(await run({})).toEqual(["turn.finished"])
  })
})
