import { afterAll, beforeAll, describe, expect, it, mock, test } from "bun:test"
import { startMockMcpServer, type MockMcpServer } from "../../../e2e/helpers/mcp-mock-server"
import {
  extractMcpToolText,
  McpAuthRequiredError,
  McpJsonRpcClient,
  McpProtocolError,
  McpTransportError,
  encodeMcpHeaderValue,
  selectModernProtocolVersion,
} from "./mcp-jsonrpc-client"

describe("McpJsonRpcClient", () => {
  it("initializes and calls tools over streamable HTTP", async () => {
    const calls: Array<{ body: string; headers: Headers }> = []
    const fetchImpl = mock(async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "")
      calls.push({ body, headers: new Headers(init?.headers) })
      if (body.includes('"method":"initialize"')) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "test" } },
          }),
          {
            status: 200,
            headers: { "mcp-session-id": "sess-1", "Content-Type": "application/json" },
          },
        )
      }
      if (body.includes('"method":"notifications/initialized"')) {
        return new Response(null, { status: 202 })
      }
      if (body.includes('"method":"tools/call"')) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            result: {
              content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
              isError: false,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      }
      return new Response("unexpected", { status: 500 })
    }) as unknown as typeof fetch

    const client = new McpJsonRpcClient({
      url: "https://example.com/mcp",
      fetchImpl,
    })
    const result = await client.callTool("get_model", { slug: "openai-gpt-4o" })
    expect(extractMcpToolText(result)).toBe('{"ok":true}')
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(calls[0]?.headers.get("User-Agent")).toBe("@modelcontextprotocol/sdk")
    expect(calls.some((call) => call.headers.get("Mcp-Session-Id") === "sess-1")).toBe(true)
  })
})

interface StubOptions {
  readonly pages?: ReadonlyArray<{ tools: unknown[]; nextCursor?: string }>
  readonly initializeStatus?: number
  readonly initializeHeaders?: Record<string, string>
  readonly listBody?: string
  readonly listStatus?: number
  readonly throwOn?: string
}

function stubServer(options: StubOptions): { fetchImpl: typeof fetch; requests: Array<Record<string, unknown>> } {
  const requests: Array<Record<string, unknown>> = []
  let page = 0
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const raw = String(init?.body ?? "")
    const payload = JSON.parse(raw) as Record<string, unknown>
    requests.push({ ...payload, headers: new Headers(init?.headers) })
    const method = payload.method

    if (options.throwOn && method === options.throwOn) {
      throw new TypeError("fetch failed")
    }

    if (method === "initialize") {
      const status = options.initializeStatus ?? 200
      if (status !== 200) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status,
          headers: { "Content-Type": "application/json", ...(options.initializeHeaders ?? {}) },
        })
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: "acme-mcp", version: "4.2.0", title: "Acme" },
            instructions: "Use responsibly.",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json", "mcp-session-id": "sess-9" } },
      )
    }

    if (method === "notifications/initialized") {
      return new Response(null, { status: 202 })
    }

    if (method === "tools/list") {
      if (options.listStatus && options.listStatus !== 200) {
        return new Response("nope", {
          status: options.listStatus,
          headers: options.initializeHeaders ?? {},
        })
      }
      if (options.listBody !== undefined) {
        return new Response(options.listBody, { status: 200, headers: { "Content-Type": "application/json" } })
      }
      const current = options.pages?.[page] ?? { tools: [] }
      page += 1
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            tools: current.tools,
            ...(current.nextCursor ? { nextCursor: current.nextCursor } : {}),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    return new Response("unexpected", { status: 500 })
  }) as unknown as typeof fetch
  return { fetchImpl, requests }
}

describe("McpJsonRpcClient.listTools", () => {
  test("negotiates protocol 2025-11-25 on the body and the header", async () => {
    const { fetchImpl, requests } = stubServer({ pages: [{ tools: [] }] })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await client.listTools()
    const initialize = requests.find((entry) => entry.method === "initialize")
    expect((initialize?.params as Record<string, unknown>).protocolVersion).toBe("2025-11-25")
    expect((initialize?.headers as Headers).get("MCP-Protocol-Version")).toBe("2025-11-25")
  })

  test("returns the tool list and the server identity from initialize", async () => {
    const { fetchImpl } = stubServer({
      pages: [{ tools: [{ name: "create_issue", inputSchema: { type: "object" } }] }],
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
    expect(result.serverInfo?.name).toBe("acme-mcp")
    expect(result.serverInfo?.version).toBe("4.2.0")
    expect(result.instructions).toBe("Use responsibly.")
    expect(result.capabilities).toEqual({ tools: { listChanged: true } })
    expect(result.truncated).toBe(false)
  })

  test("follows nextCursor pagination", async () => {
    const { fetchImpl, requests } = stubServer({
      pages: [
        { tools: [{ name: "a" }], nextCursor: "page-2" },
        { tools: [{ name: "b" }], nextCursor: "page-3" },
        { tools: [{ name: "c" }] },
      ],
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(3)
    const listCalls = requests.filter((entry) => entry.method === "tools/list")
    expect((listCalls[1]?.params as Record<string, unknown>).cursor).toBe("page-2")
  })

  test("bounds a vast tool list by page count and by tool count", async () => {
    const pages = Array.from({ length: 60 }, (_, index) => ({
      tools: [{ name: `tool_${index}` }],
      nextCursor: `page-${index + 1}`,
    }))
    const { fetchImpl } = stubServer({ pages })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools({ maxPages: 3, maxTools: 100 })
    expect(result.tools).toHaveLength(3)
    expect(result.truncated).toBe(true)
  })

  test("stops at maxTools even inside one page", async () => {
    const { fetchImpl } = stubServer({
      pages: [{ tools: Array.from({ length: 40 }, (_, index) => ({ name: `tool_${index}` })) }],
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools({ maxTools: 10 })
    expect(result.tools).toHaveLength(10)
    expect(result.truncated).toBe(true)
  })

  test("refuses to loop forever on a repeated cursor", async () => {
    const { fetchImpl } = stubServer({
      pages: Array.from({ length: 30 }, () => ({ tools: [{ name: "same" }], nextCursor: "stuck" })),
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools({ maxPages: 10 })
    expect(result.tools.length).toBeLessThanOrEqual(2)
    expect(result.truncated).toBe(true)
  })

  test("raises McpAuthRequiredError with the WWW-Authenticate challenge on 401", async () => {
    const { fetchImpl } = stubServer({
      initializeStatus: 401,
      initializeHeaders: {
        "WWW-Authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
      },
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpAuthRequiredError)
    expect((error as McpAuthRequiredError).httpStatus).toBe(401)
    expect((error as McpAuthRequiredError).wwwAuthenticate).toContain("resource_metadata=")
    expect((error as McpAuthRequiredError).resourceMetadataUrl).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource",
    )
  })

  test("raises McpAuthRequiredError on 403 too", async () => {
    const { fetchImpl } = stubServer({ initializeStatus: 403 })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpAuthRequiredError)
  })

  test("raises McpProtocolError on malformed JSON-RPC", async () => {
    const { fetchImpl } = stubServer({ listBody: "<html>gateway error</html>" })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpProtocolError)
  })

  test("raises McpProtocolError when the result is not a tools envelope", async () => {
    const { fetchImpl } = stubServer({
      listBody: JSON.stringify({ jsonrpc: "2.0", id: 2, result: { notTools: [] } }),
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpProtocolError)
  })

  test("raises McpProtocolError carrying the JSON-RPC error code", async () => {
    const { fetchImpl } = stubServer({
      listBody: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32601, message: "Method not found" },
      }),
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpProtocolError)
    expect((error as McpProtocolError).jsonRpcCode).toBe(-32601)
  })

  test("raises McpTransportError when the endpoint is unreachable", async () => {
    const { fetchImpl } = stubServer({ throwOn: "initialize" })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpTransportError)
    expect((error as McpTransportError).message).not.toContain("fetch failed")
  })

  test("raises McpTransportError on a 5xx", async () => {
    const { fetchImpl } = stubServer({ listStatus: 502 })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpTransportError)
    expect((error as McpTransportError).httpStatus).toBe(502)
  })

  test("refuses a response body past the configured byte budget", async () => {
    const { fetchImpl } = stubServer({
      listBody: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: { tools: [{ name: "big", description: "x".repeat(5_000) }] },
      }),
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl, maxResponseBytes: 1_024 })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpProtocolError)
  })
})

interface ModernStubOptions {
  readonly supportedVersions?: readonly string[]
  readonly discoverAnswersAnyVersion?: boolean
  readonly tools?: unknown[]
  readonly initializeRejectionNamesVersions?: boolean
}

interface ModernCall {
  readonly method: string
  readonly headers: Headers
  readonly payload: Record<string, unknown>
}

function modernStubServer(options: ModernStubOptions = {}): {
  fetchImpl: typeof fetch
  calls: ModernCall[]
} {
  const supported = options.supportedVersions ?? ["2026-07-28"]
  const calls: ModernCall[] = []
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    const headers = new Headers(init?.headers)
    const method = String(payload.method ?? "")
    calls.push({ method, headers, payload })
    const id = payload.id ?? null
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } })

    if (method === "initialize") {
      const error =
        options.initializeRejectionNamesVersions === false
          ? { code: -32020, message: "Mcp-Method header is required" }
          : { code: -32020, message: "Mcp-Method header is required", data: { supported } }
      return json({ jsonrpc: "2.0", id, error }, 400)
    }
    const params = (payload.params ?? {}) as Record<string, unknown>
    const meta = (params._meta ?? {}) as Record<string, unknown>
    const version = meta["io.modelcontextprotocol/protocolVersion"]
    if (headers.get("Mcp-Method") !== method) {
      return json({ jsonrpc: "2.0", id, error: { code: -32020, message: "Mcp-Method mismatch" } }, 400)
    }
    if (headers.get("MCP-Protocol-Version") !== version) {
      return json({ jsonrpc: "2.0", id, error: { code: -32020, message: "version mismatch" } }, 400)
    }
    if (typeof meta["io.modelcontextprotocol/clientCapabilities"] !== "object") {
      return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "clientCapabilities required" } }, 400)
    }
    const exempt = method === "server/discover" && options.discoverAnswersAnyVersion === true
    if (!exempt && !supported.includes(String(version))) {
      return json(
        { jsonrpc: "2.0", id, error: { code: -32022, message: "Unsupported protocol version", data: { supported } } },
        400,
      )
    }
    if (method === "server/discover") {
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: supported,
          capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "modern-stub", version: "1.0.0" } },
        },
      })
    }
    if (method === "tools/list") {
      return json({
        jsonrpc: "2.0",
        id,
        result: { resultType: "complete", tools: options.tools ?? [], ttlMs: 1000, cacheScope: "private" },
      })
    }
    if (method === "tools/call") {
      if (headers.get("Mcp-Name") !== params.name) {
        return json({ jsonrpc: "2.0", id, error: { code: -32020, message: "Mcp-Name mismatch" } }, 400)
      }
      return json({
        jsonrpc: "2.0",
        id,
        result: { resultType: "complete", content: [{ type: "text", text: "ok" }], isError: false },
      })
    }
    return json({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } }, 404)
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

describe("McpJsonRpcClient protocol revisions", () => {
  it("negotiates 2026-07-28 with a server that refuses the initialize handshake", async () => {
    const { fetchImpl, calls } = modernStubServer({ tools: [{ name: "search" }] })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const listed = await client.listTools()

    expect(listed.tools).toEqual([{ name: "search" }])
    expect(client.protocolEra).toBe("modern")
    expect(calls.map((call) => call.method)).toEqual(["initialize", "server/discover", "tools/list"])
    for (const call of calls.slice(1)) {
      const meta = ((call.payload.params ?? {}) as Record<string, unknown>)._meta as Record<string, unknown>
      expect(meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28")
      expect(meta["io.modelcontextprotocol/clientCapabilities"]).toEqual({})
      expect(call.headers.get("Mcp-Method")).toBe(call.method)
      expect(call.headers.get("Mcp-Session-Id")).toBeNull()
    }
    expect(calls.some((call) => call.method === "notifications/initialized")).toBe(false)
  })

  it("reads a reserved modern error code alone as a modern server", async () => {
    const { fetchImpl, calls } = modernStubServer({
      tools: [{ name: "search" }],
      initializeRejectionNamesVersions: false,
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const listed = await client.listTools()
    expect(listed.tools).toEqual([{ name: "search" }])
    expect(client.protocolEra).toBe("modern")
    expect(calls.map((call) => call.method)).toEqual(["initialize", "server/discover", "tools/list"])
  })

  it("mirrors the tool name into Mcp-Name on the new revision", async () => {
    const { fetchImpl, calls } = modernStubServer()
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await client.callTool("get_model", { slug: "openai-gpt-4o" })
    const call = calls.find((entry) => entry.method === "tools/call")
    expect(call?.headers.get("Mcp-Name")).toBe("get_model")
  })

  it("keeps driving a 2025-11-25 server through the initialize handshake", async () => {
    const { fetchImpl, requests } = stubServer({ pages: [{ tools: [{ name: "search" }] }] })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await client.listTools()
    expect(client.protocolEra).toBe("legacy")
    expect(requests.map((request) => request.method)).toContain("notifications/initialized")
    for (const request of requests) {
      expect((request.params as Record<string, unknown> | undefined)?._meta).toBeUndefined()
    }
  })

  it("refuses a server whose only advertised revision it cannot speak", async () => {
    for (const discoverAnswersAnyVersion of [false, true]) {
      const { fetchImpl, calls } = modernStubServer({
        supportedVersions: ["2031-01-01"],
        discoverAnswersAnyVersion,
      })
      const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
      await expect(client.listTools()).rejects.toThrow(McpProtocolError)
      expect(calls.some((call) => call.method === "tools/list")).toBe(false)
      expect(calls.some((call) => call.method === "server/discover")).toBe(true)
    }
  })

  it("refuses an interim result rather than reading it as a completed one", async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } })
      if (payload.method === "initialize") {
        return json(
          {
            jsonrpc: "2.0",
            id: payload.id,
            error: { code: -32020, message: "modern", data: { supported: ["2026-07-28"] } },
          },
          400,
        )
      }
      if (payload.method === "server/discover") {
        return json({
          jsonrpc: "2.0",
          id: payload.id,
          result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: {} },
        })
      }
      return json({
        jsonrpc: "2.0",
        id: payload.id,
        result: { resultType: "input_required", inputRequests: [{ method: "elicitation/create" }] },
      })
    }) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.callTool("get_model", {})).rejects.toThrow(
      "The MCP endpoint returned an interim result this client cannot complete",
    )
  })
})

describe("header value encoding", () => {
  it("base64-encodes anything that is not a safe plain ASCII header value", () => {
    expect(encodeMcpHeaderValue("us-west1")).toBe("us-west1")
    expect(encodeMcpHeaderValue("Hello, 世界")).toBe("=?base64?SGVsbG8sIOS4lueVjA==?=")
    expect(encodeMcpHeaderValue(" padded ")).toBe("=?base64?IHBhZGRlZCA=?=")
    expect(encodeMcpHeaderValue("=?base64?literal?=")).toBe("=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=")
    const injected = encodeMcpHeaderValue("evil\r\nx-injected: 1")
    expect(injected).not.toContain("\r")
    expect(injected).not.toContain("\n")
  })

  it("selects the newest mutually supported modern revision, and nothing older", () => {
    expect(selectModernProtocolVersion(["2026-07-28", "2025-11-25"])).toBe("2026-07-28")
    expect(selectModernProtocolVersion(["2025-11-25"])).toBeNull()
    expect(selectModernProtocolVersion(["2031-01-01"])).toBeNull()
  })
})

interface SseStubOptions {
  readonly tools?: unknown[]
  readonly wwwAuthenticate?: string | null
  readonly splitDataLines?: boolean
  readonly contentType?: string
}

function sseFrame(envelope: unknown, splitDataLines: boolean): string {
  const json = JSON.stringify(envelope)
  if (!splitDataLines) return `event: message\ndata: ${json}\n\n`
  const midpoint = json.indexOf(',"result"')
  const head = json.slice(0, midpoint + 1)
  const tail = json.slice(midpoint + 1)
  return `event: message\ndata: ${head}\ndata: ${tail}\n\n`
}

function sseStubServer(options: SseStubOptions = {}): { fetchImpl: typeof fetch; methods: string[] } {
  const methods: string[] = []
  const challenge = options.wwwAuthenticate
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    const method = String(payload.method ?? "")
    methods.push(method)
    const headers: Record<string, string> = {
      "Content-Type": options.contentType ?? "text/event-stream",
      ...(challenge === null || challenge === undefined ? {} : { "WWW-Authenticate": challenge }),
    }
    if (method === "notifications/initialized") {
      return new Response(null, { status: 202, headers })
    }
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-11-25",
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: "context7", version: "1.0.0" },
          }
        : { tools: options.tools ?? [] }
    return new Response(sseFrame({ jsonrpc: "2.0", id: payload.id, result }, options.splitDataLines ?? false), {
      status: 200,
      headers,
    })
  }) as unknown as typeof fetch
  return { fetchImpl, methods }
}

const OPTIONAL_OAUTH_CHALLENGE =
  'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"'

describe("McpJsonRpcClient over text/event-stream", () => {
  it("reads a tools/list result out of an SSE reply whose first line is an event field", async () => {
    const { fetchImpl } = sseStubServer({ tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }] })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
    expect(result.serverInfo?.name).toBe("context7")
  })

  it("keeps a 200 carrying an advisory WWW-Authenticate header as a success", async () => {
    const { fetchImpl } = sseStubServer({
      tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }, { name: "get-library-docs" }],
      wwwAuthenticate: OPTIONAL_OAUTH_CHALLENGE,
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(2)
  })

  it("joins an SSE result split across several data lines", async () => {
    const { fetchImpl } = sseStubServer({
      tools: [{ name: "get-library-docs", inputSchema: { type: "object" } }],
      wwwAuthenticate: OPTIONAL_OAUTH_CHALLENGE,
      splitDataLines: true,
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
  })

  it("never sniffs SSE framing out of a reply labelled as JSON", async () => {
    const { fetchImpl } = sseStubServer({
      tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }],
      contentType: "application/json",
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpProtocolError)
  })

  it("matches the event-stream content type by its essence", async () => {
    const { fetchImpl } = sseStubServer({
      tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }],
      contentType: "Text/Event-Stream; charset=utf-8",
    })
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
  })

  it("frames events on CRLF and lone CR line endings", async () => {
    for (const newline of ["\r\n", "\r"]) {
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        if (payload.method === "notifications/initialized") return new Response(null, { status: 202 })
        const result =
          payload.method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "crlf" } }
            : { tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }] }
        const body = [
          "event: message",
          `data: ${JSON.stringify({ jsonrpc: "2.0", id: payload.id, result })}`,
          "",
          "",
        ].join(newline)
        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
      }) as unknown as typeof fetch
      const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
      const result = await client.listTools()
      expect(result.tools).toHaveLength(1)
    }
  })

  it("discards an event the server never terminated", async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      if (payload.method === "notifications/initialized") return new Response(null, { status: 202 })
      const frame = `data: ${JSON.stringify({ jsonrpc: "2.0", id: payload.id, result: { tools: [] } })}`
      if (payload.method === "tools/list") {
        return new Response(frame, { status: 200, headers: { "Content-Type": "text/event-stream" } })
      }
      const result = { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "cut" } }
      return new Response(`data: ${JSON.stringify({ jsonrpc: "2.0", id: payload.id, result })}\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    }) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    await expect(client.listTools()).rejects.toBeInstanceOf(McpProtocolError)
  })

  it("skips a notification event that precedes the response on the same stream", async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const method = String(payload.method ?? "")
      if (method === "notifications/initialized") return new Response(null, { status: 202 })
      const result =
        method === "initialize"
          ? { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "chatty" } }
          : { tools: [{ name: "resolve-library-id", inputSchema: { type: "object" } }] }
      const body = [
        "event: message",
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info" } })}`,
        "",
        "event: message",
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: payload.id, result })}`,
        "",
        "",
      ].join("\n")
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
    expect(result.serverInfo?.name).toBe("chatty")
  })

  it("falls back to the event carrying a result when the server echoes an id we never sent", async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const method = String(payload.method ?? "")
      if (method === "notifications/initialized") return new Response(null, { status: 202 })
      const result =
        method === "initialize"
          ? { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "muddled" } }
          : { tools: [{ name: "get-library-docs", inputSchema: { type: "object" } }] }
      const body = [
        "event: message",
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}`,
        "",
        "event: message",
        `data: ${JSON.stringify({ jsonrpc: "2.0", id: 9_999, result })}`,
        "",
        "",
      ].join("\n")
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(1)
    expect(result.serverInfo?.name).toBe("muddled")
  })

  it("still refuses a 401 that carries the challenge", async () => {
    const fetchImpl = (async () =>
      new Response("event: message\ndata: {}\n\n", {
        status: 401,
        headers: { "Content-Type": "text/event-stream", "WWW-Authenticate": OPTIONAL_OAUTH_CHALLENGE },
      })) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpAuthRequiredError)
    expect((error as McpAuthRequiredError).resourceMetadataUrl).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource",
    )
  })

  it("still refuses a 401 that carries no challenge at all", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch
    const client = new McpJsonRpcClient({ url: "https://example.com/mcp", fetchImpl })
    const error = await client.listTools().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(McpAuthRequiredError)
    expect((error as McpAuthRequiredError).httpStatus).toBe(401)
    expect((error as McpAuthRequiredError).wwwAuthenticate).toBeNull()
  })
})

describe("McpJsonRpcClient against a live mock MCP server speaking SSE", () => {
  let mockServer: MockMcpServer

  beforeAll(async () => {
    mockServer = await startMockMcpServer([{ name: "resolve-library-id" }, { name: "get-library-docs" }], {
      transport: "sse",
      advisoryChallenge: true,
      protectedResourceUrl: "https://mcp.example.com/.well-known/oauth-protected-resource",
    })
  })

  afterAll(async () => {
    await mockServer.close()
  })

  it("lists the tools of a server that answers 200 with SSE framing and an advisory challenge", async () => {
    mockServer.setTransport("sse")
    const client = new McpJsonRpcClient({
      url: mockServer.url,
      fetchImpl: (target, init) => fetch(String(target), init),
    })
    const result = await client.listTools()
    expect(result.tools.map((tool) => (tool as { name: string }).name)).toEqual([
      "resolve-library-id",
      "get-library-docs",
    ])
    expect(result.serverInfo?.name).toBe("mock-mcp-server")
  })

  it("lists the tools when that server splits one result across two data lines", async () => {
    mockServer.setTransport("sse_split_data")
    const client = new McpJsonRpcClient({
      url: mockServer.url,
      fetchImpl: (target, init) => fetch(String(target), init),
    })
    const result = await client.listTools()
    expect(result.tools).toHaveLength(2)
  })

  it("still refuses when that same server demands authorisation", async () => {
    mockServer.setTransport("sse")
    mockServer.setAuthorizationMode("oauth_challenge")
    const client = new McpJsonRpcClient({
      url: mockServer.url,
      fetchImpl: (target, init) => fetch(String(target), init),
    })
    const error = await client.listTools().catch((caught: unknown) => caught)
    mockServer.setAuthorizationMode("open")
    expect(error).toBeInstanceOf(McpAuthRequiredError)
    expect((error as McpAuthRequiredError).httpStatus).toBe(401)
  })
})

describe("McpJsonRpcClient default egress", () => {
  it("uses pinned egress, so a private target is refused before any connection", async () => {
    const { UrlValidation } = await import("@vindcom/platform-core/security/url-validation")
    const client = new McpJsonRpcClient({ url: "https://169.254.169.254/mcp", timeoutMs: 2_000 })
    await expect(client.initialize()).rejects.toBeInstanceOf(UrlValidation.BlockedOutboundTargetError)
  })

  it("refuses a loopback target", async () => {
    const client = new McpJsonRpcClient({ url: "https://127.0.0.1/mcp", timeoutMs: 2_000 })
    await expect(client.initialize()).rejects.toThrow()
  })
})
