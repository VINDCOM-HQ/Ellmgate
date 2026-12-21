import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient, GatewayRequestError } from "./gateway-client"

const originalFetch = globalThis.fetch

function stubGateway(data: unknown, nextCursor?: string | null): string[] {
  const response = nextCursor === undefined ? { data } : { data, nextCursor }
  const bodies: string[] = []
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body === "string") bodies.push(init.body)
    return new Response(JSON.stringify(response), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return bodies
}

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("the gateway client reads native replies through the generated schemas", () => {
  it("reads the provider list with only the fields the pickers use", async () => {
    stubGateway([
      {
        id: "openai",
        name: "OpenAI",
        models: { "gpt-5": { id: "gpt-5", name: "GPT-5", limit: { context: 400000, output: 128000 } } },
        defaultModelId: "gpt-5",
        authType: "api_key",
      },
    ])
    const providers = await client().listModels()
    expect(providers[0]?.models["gpt-5"]?.limit.context).toBe(400000)
    expect(providers[0]?.defaultModelId).toBe("gpt-5")
  })

  it("refuses the provider catalogue wrapped in an object", async () => {
    stubGateway({ all: [], default: {}, authTypes: {} })
    const failure = await client()
      .listModels()
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayRequestError)
  })

  it("refuses a reply outside the contract as an upstream failure", async () => {
    stubGateway([{ id: "not-a-uuid", title: 7 }], null)
    const failure = await client()
      .listSessions()
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayRequestError)
    expect((failure as GatewayRequestError).status).toBe(502)
    expect((failure as GatewayRequestError).code).toBe("upstream_failed")
  })

  it("reads the selectable persona list as an array", async () => {
    stubGateway([
      {
        name: "build",
        description: null,
        mode: "primary",
        hidden: false,
        enabled: true,
        permission: {},
        color: null,
      },
    ])
    const personas = await client().listPersonas()
    expect(personas.map((persona) => persona.name)).toEqual(["build"])
  })

  it("refuses a session body outside the request contract before it is sent", async () => {
    const bodies = stubGateway({})
    const failure = await client()
      .createSession(JSON.parse('{"title":"x","stream":true}'))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(bodies).toEqual([])
  })
})

describe("the gateway client follows pages and updates sessions in one PATCH", () => {
  const session = (id: string) => ({
    id,
    title: "t",
    tags: [],
    modelId: null,
    providerId: null,
    activeLeafId: null,
    archivedAt: null,
    folderId: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    policyHold: null,
  })

  it("reads every session page until the cursor runs out", async () => {
    const urls: string[] = []
    const pages: Record<string, unknown> = {
      first: { data: [session("0192f7a0-0000-7000-8000-000000000001")], nextCursor: "c2" },
      c2: { data: [session("0192f7a0-0000-7000-8000-000000000002")], nextCursor: null },
    }
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      urls.push(url.pathname + url.search)
      const body = pages[url.searchParams.get("cursor") ?? "first"]
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof fetch
    const sessions = await client().listSessions()
    expect(sessions.map((row) => row.id.slice(-1))).toEqual(["1", "2"])
    expect(urls).toEqual(["/api/v1/sessions", "/api/v1/sessions?cursor=c2"])
  })

  it("archives and moves through PATCH on the session itself", async () => {
    const seen: Array<{ url: string; method: string; body: unknown }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: new URL(String(input)).pathname,
        method: (init?.method ?? "GET").toUpperCase(),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      })
      return new Response(JSON.stringify({ data: session("0192f7a0-0000-7000-8000-000000000001") }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch
    const id = "0192f7a0-0000-7000-8000-000000000001"
    await client().setArchived(id, true)
    await client().setSessionFolder(id, null)
    await client().setActiveLeaf(id, "0192f7a0-0000-7000-8000-000000000009")
    expect(seen.map((call) => call.method)).toEqual(["PATCH", "PATCH", "PATCH"])
    expect(new Set(seen.map((call) => call.url))).toEqual(new Set([`/api/v1/sessions/${id}`]))
    expect(seen.map((call) => call.body)).toEqual([
      { archived: true },
      { folderId: null },
      { activeLeafId: "0192f7a0-0000-7000-8000-000000000009" },
    ])
  })

  it("posts a turn to the session's turns collection without a body session id", async () => {
    const seen: Array<{ url: string; body: string; accept: string | null }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: new URL(String(input)).pathname, body: String(init?.body ?? ""), accept: new Headers(init?.headers).get("accept") })
      return new Response('event: turn.finished\nid: 1\ndata: {"finishReason":"stop","refusalClass":null,"policyHold":null}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })
    }) as typeof fetch
    const id = "0192f7a0-0000-7000-8000-000000000001"
    await client().chatCompletion(
      id,
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      () => undefined,
      new AbortController().signal,
    )
    expect(seen[0]?.accept).toBe("text/event-stream; assistant-message-id=1")
    expect(seen[0]?.url).toBe(`/api/v1/sessions/${id}/turns`)
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ model: "m", messages: [{ role: "user", content: "hi" }] })
  })
})
