import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient } from "./gateway-client"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("WebUI gateway requests identify the client", () => {
  it("names the WebUI in x-ellmgate-client and sends no client-type header", async () => {
    const seen: Headers[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers))
      return new Response(JSON.stringify({ data: [], nextCursor: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    await createGatewayClient({ baseUrl: "http://gateway.test/" }).listSessions()
    expect(seen[0]?.get("x-ellmgate-client")).toMatch(/^webui\//)
    expect(seen[0]?.has("x-ellmgate-client-type")).toBe(false)
  })
})
