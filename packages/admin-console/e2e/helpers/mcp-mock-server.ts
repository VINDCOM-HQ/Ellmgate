import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { randomUUID } from "node:crypto"
import { MCP_PROTOCOL_VERSION } from "../../src/schema/mcp-shared.sql"

export const MOCK_MCP_ENDPOINT_PATH = "/mcp"
export const MOCK_MCP_PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource/mcp"

const METHOD_INITIALIZE = "initialize"
const METHOD_INITIALIZED = "notifications/initialized"
const METHOD_TOOLS_LIST = "tools/list"

export interface MockMcpTool {
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly inputSchema?: Record<string, unknown>
  readonly outputSchema?: Record<string, unknown>
  readonly annotations?: Record<string, unknown>
  readonly requiresUserInteraction?: boolean
}

export interface RecordedMcpRequest {
  readonly method: string
  readonly protocolVersion: string | null
  readonly sessionId: string | null
  readonly accept: string | null
  readonly hasAuthorization: boolean
}

export type MockMcpAuthorizationMode = "open" | "oauth_challenge" | "bare_challenge" | "silent_refusal"

export type MockMcpTransport = "json" | "sse" | "sse_split_data"

export interface MockMcpServerOptions {
  readonly authorization?: MockMcpAuthorizationMode
  readonly protectedResourceUrl?: string
  readonly expectedAuthorization?: string
  readonly transport?: MockMcpTransport
  readonly advisoryChallenge?: boolean
}

export interface MockMcpServer {
  readonly url: string
  readonly origin: string
  readonly sessionId: string
  readonly protectedResourceUrl: string
  setAuthorizationMode(mode: MockMcpAuthorizationMode): void
  setTransport(transport: MockMcpTransport): void
  setAdvisoryChallenge(enabled: boolean): void
  setTools(tools: readonly MockMcpTool[]): void
  requests(): readonly RecordedMcpRequest[]
  methods(): readonly string[]
  forgetRequests(): void
  close(): Promise<void>
}

function listing(tool: MockMcpTool): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    name: tool.name,
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
  }
  if (tool.title !== undefined) entry.title = tool.title
  if (tool.description !== undefined) entry.description = tool.description
  if (tool.outputSchema !== undefined) entry.outputSchema = tool.outputSchema
  if (tool.annotations !== undefined) entry.annotations = tool.annotations
  if (tool.requiresUserInteraction === true) entry.requiresUserInteraction = true
  return entry
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf-8")
}

function header(request: IncomingMessage, name: string): string | null {
  const value = request.headers[name]
  if (value === undefined) return null
  return Array.isArray(value) ? (value[0] ?? null) : value
}

function respond(response: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string>): void {
  response.writeHead(status, { "content-type": "application/json", ...extraHeaders })
  response.end(body === undefined ? "" : JSON.stringify(body))
}

function sseBody(envelope: unknown, transport: MockMcpTransport): string {
  const json = JSON.stringify(envelope)
  if (transport !== "sse_split_data") return `event: message\ndata: ${json}\n\n`
  const boundary = json.indexOf(',"result"')
  if (boundary < 0) return `event: message\ndata: ${json}\n\n`
  return `event: message\ndata: ${json.slice(0, boundary + 1)}\ndata: ${json.slice(boundary + 1)}\n\n`
}

function respondFramed(
  response: ServerResponse,
  transport: MockMcpTransport,
  body: unknown,
  extraHeaders: Record<string, string>,
): void {
  if (transport === "json") {
    respond(response, 200, body, extraHeaders)
    return
  }
  response.writeHead(200, { "content-type": "text/event-stream", ...extraHeaders })
  response.end(sseBody(body, transport))
}

export const MCP_CLIENT_SOURCE = "src/lib/server/mcp-jsonrpc-client.ts"

const MCP_USER_AGENT = "@modelcontextprotocol/sdk"
const MCP_ACCEPT = "application/json, text/event-stream"
const UNAUTHORIZED_DESCRIPTION = "authorisation is required for this resource"

async function postJsonRpc(
  url: string,
  sessionId: string | null,
  body: Record<string, unknown>,
): Promise<{ response: Response; sessionId: string | null }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: MCP_ACCEPT,
    "User-Agent": MCP_USER_AGENT,
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
  }
  if (sessionId !== null) headers["Mcp-Session-Id"] = sessionId
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) })
  return { response, sessionId: response.headers.get("mcp-session-id") ?? sessionId }
}

export async function initializeAndListTools(url: string): Promise<readonly unknown[]> {
  const initialize = await postJsonRpc(url, null, {
    jsonrpc: "2.0",
    id: 1,
    method: METHOD_INITIALIZE,
    params: {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "ellmgate-admin-console", version: "1.0.0" },
    },
  })
  if (!initialize.response.ok) {
    throw new Error(`mock MCP initialize failed: ${initialize.response.status}`)
  }

  const acknowledged = await postJsonRpc(url, initialize.sessionId, {
    jsonrpc: "2.0",
    method: METHOD_INITIALIZED,
  })
  if (!acknowledged.response.ok) {
    throw new Error(`mock MCP initialized notification failed: ${acknowledged.response.status}`)
  }

  const listed = await postJsonRpc(url, initialize.sessionId, {
    jsonrpc: "2.0",
    id: 2,
    method: METHOD_TOOLS_LIST,
    params: {},
  })
  const document = (await listed.response.json()) as { result?: { tools?: unknown } }
  const tools = document.result?.tools
  if (!Array.isArray(tools)) {
    throw new Error("mock MCP tools/list did not return a tool array")
  }
  return tools
}

export async function startMockMcpServer(
  initialTools: readonly MockMcpTool[],
  options?: MockMcpServerOptions,
): Promise<MockMcpServer> {
  const sessionId = `mcp-session-${randomUUID()}`
  let tools: readonly MockMcpTool[] = [...initialTools]
  let recorded: RecordedMcpRequest[] = []
  let authorization: MockMcpAuthorizationMode = options?.authorization ?? "open"
  let transport: MockMcpTransport = options?.transport ?? "json"
  let advisoryChallenge = options?.advisoryChallenge ?? false
  let protectedResourceUrl = options?.protectedResourceUrl ?? ""
  const expectedAuthorization = options?.expectedAuthorization ?? null

  const isAuthorised = (request: IncomingMessage): boolean => {
    if (authorization === "open") return true
    if (expectedAuthorization === null) return false
    return header(request, "authorization") === expectedAuthorization
  }

  const advisoryHeaders = (): Record<string, string> =>
    advisoryChallenge ? { "www-authenticate": `Bearer resource_metadata="${protectedResourceUrl}"` } : {}

  const refuse = (response: ServerResponse): void => {
    const challenge =
      authorization === "oauth_challenge"
        ? { "www-authenticate": `Bearer resource_metadata="${protectedResourceUrl}"` }
        : authorization === "bare_challenge"
          ? { "www-authenticate": 'Bearer realm="mcp"' }
          : {}
    respond(response, 401, { error: "invalid_token", error_description: UNAUTHORIZED_DESCRIPTION }, challenge)
  }

  const server: Server = createServer((request, response) => {
    void (async () => {
      if (request.method !== "POST" || !(request.url ?? "").startsWith(MOCK_MCP_ENDPOINT_PATH)) {
        respond(response, 404, { error: "not_found" }, {})
        return
      }

      const raw = await readBody(request)
      let document: Record<string, unknown> = {}
      try {
        document = JSON.parse(raw) as Record<string, unknown>
      } catch {
        respond(response, 400, { error: "invalid_json" }, {})
        return
      }

      const method = typeof document.method === "string" ? document.method : ""
      const id = document.id
      recorded = [
        ...recorded,
        {
          method,
          protocolVersion: header(request, "mcp-protocol-version"),
          sessionId: header(request, "mcp-session-id"),
          accept: header(request, "accept"),
          hasAuthorization: header(request, "authorization") !== null,
        },
      ]

      if (!isAuthorised(request)) {
        refuse(response)
        return
      }

      if (method === METHOD_INITIALIZE) {
        respondFramed(
          response,
          transport,
          {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: "mock-mcp-server", version: "0.1.0" },
            },
          },
          { "mcp-session-id": sessionId, ...advisoryHeaders() },
        )
        return
      }

      if (method === METHOD_INITIALIZED) {
        response.writeHead(202, advisoryHeaders())
        response.end()
        return
      }

      if (method === METHOD_TOOLS_LIST) {
        respondFramed(
          response,
          transport,
          { jsonrpc: "2.0", id, result: { tools: tools.map(listing) } },
          advisoryHeaders(),
        )
        return
      }

      respond(
        response,
        200,
        { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } },
        advisoryHeaders(),
      )
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") {
    throw new Error("mock MCP server did not bind a TCP port")
  }
  const origin = `http://127.0.0.1:${address.port}`
  if (protectedResourceUrl.length === 0) {
    protectedResourceUrl = `${origin}${MOCK_MCP_PROTECTED_RESOURCE_PATH}`
  }

  return {
    url: `${origin}${MOCK_MCP_ENDPOINT_PATH}`,
    origin,
    sessionId,
    protectedResourceUrl,
    setAuthorizationMode(mode) {
      authorization = mode
    },
    setTransport(next) {
      transport = next
    },
    setAdvisoryChallenge(enabled) {
      advisoryChallenge = enabled
    },
    setTools(next) {
      tools = [...next]
    },
    requests() {
      return recorded
    },
    methods() {
      return recorded.map((entry) => entry.method)
    },
    forgetRequests() {
      recorded = []
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    },
  }
}
