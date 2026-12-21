import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient } from "./gateway-client"

const originalFetch = globalThis.fetch

const ids = [
  "0190a5b0-0000-7000-8000-000000000001",
  "0190a5b0-0000-7000-8000-000000000002",
  "0190a5b0-0000-7000-8000-000000000003",
  "0190a5b0-0000-7000-8000-000000000004",
  "0190a5b0-0000-7000-8000-000000000005",
] as const

function message(index: number) {
  return {
    id: ids[index],
    parentId: index === 0 ? null : ids[index - 1],
    role: "user",
    content: `message ${index + 1}`,
    modelId: null,
    providerId: null,
    tokensPrompt: 0,
    tokensCompletion: 0,
    createdAt: `2026-11-18T00:00:0${index}Z`,
  }
}

const pages: Record<string, { data: unknown[]; nextCursor: string | null }> = {
  "": { data: [message(3), message(4)], nextCursor: "older-1" },
  "older-1": { data: [message(1), message(2)], nextCursor: "older-2" },
  "older-2": { data: [message(0)], nextCursor: null },
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("the WebUI reads a session transcript the gateway pages newest first", () => {
  it("follows every older page and returns the whole transcript oldest first", async () => {
    const requested: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      requested.push(`${url.pathname}${url.search}`)
      const page = pages[url.searchParams.get("cursor") ?? ""]
      return new Response(JSON.stringify(page), { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof fetch
    const client = createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })

    const transcript = await client.listMessages("sess-1")

    expect(transcript.map((entry) => entry.content)).toEqual([
      "message 1",
      "message 2",
      "message 3",
      "message 4",
      "message 5",
    ])
    expect(requested).toEqual([
      "/api/v1/sessions/sess-1/messages?includePersonaNames=true",
      "/api/v1/sessions/sess-1/messages?cursor=older-1&includePersonaNames=true",
      "/api/v1/sessions/sess-1/messages?cursor=older-2&includePersonaNames=true",
    ])
  })

  it("retries the first page without optional fields on an older Gateway", async () => {
    const queries: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      queries.push(url.search)
      if (url.searchParams.has("includePersonaNames")) return Response.json({}, { status: 400 })
      return Response.json(pages[url.searchParams.get("cursor") ?? ""])
    }) as typeof fetch
    const client = createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
    expect(await client.listMessages("one")).toHaveLength(5)
    expect(queries).toEqual(["?includePersonaNames=true", "", "?cursor=older-1", "?cursor=older-2"])
  })

  it("propagates denial and a bad continuation cursor without downgrading", async () => {
    for (const status of [403, 400]) {
      let count = 0
      globalThis.fetch = (async () => {
        count++
        if (status === 400 && count === 1) return Response.json(pages[""])
        return Response.json({}, { status })
      }) as typeof fetch
      const client = createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
      await expect(client.listMessages("one")).rejects.toThrow()
      expect(count).toBe(status === 400 ? 2 : 1)
    }
  })
})
