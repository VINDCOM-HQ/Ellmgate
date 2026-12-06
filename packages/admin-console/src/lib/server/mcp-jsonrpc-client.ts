import { z } from "zod"
import { normalizeMcpHeaders } from "#lib/mcp-headers.ts"
import { parseWwwAuthenticateResourceMetadata } from "#lib/mcp-www-authenticate.ts"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { createSseParser, isEventStream } from "@ellmgate-ai/util/sse"
import { MCP_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION_MODERN, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "#schema"

const DEFAULT_TIMEOUT_MS = 12_000
const MCP_USER_AGENT = "@modelcontextprotocol/sdk"
const MAX_RESPONSE_BYTES = 512_000
const DEFAULT_MAX_LIST_PAGES = 20
const DEFAULT_MAX_TOOLS = 1_024

export { MCP_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION_MODERN }
export { parseWwwAuthenticateResourceMetadata }

export type McpProtocolEra = "legacy" | "modern"

const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion"
const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo"
const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities"
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo"
const METHOD_SERVER_DISCOVER = "server/discover"
const MODERN_JSON_RPC_CODES = [-32020, -32021, -32022, -32601]
const MCP_CLIENT_INFO = { name: "ellmgate-admin-console", version: "1.0.0" } as const

export class McpTransportError extends Error {
  readonly httpStatus?: number

  constructor(message: string, options?: { httpStatus?: number }) {
    super(message)
    this.name = "McpTransportError"
    this.httpStatus = options?.httpStatus
  }
}

export class McpProtocolError extends Error {
  readonly jsonRpcCode?: number

  constructor(message: string, options?: { jsonRpcCode?: number }) {
    super(message)
    this.name = "McpProtocolError"
    this.jsonRpcCode = options?.jsonRpcCode
  }
}

export class McpAuthRequiredError extends Error {
  readonly httpStatus: number
  readonly wwwAuthenticate: string | null
  readonly resourceMetadataUrl: string | null

  constructor(
    message: string,
    options: { httpStatus: number; wwwAuthenticate?: string | null; resourceMetadataUrl?: string | null },
  ) {
    super(message)
    this.name = "McpAuthRequiredError"
    this.httpStatus = options.httpStatus
    this.wwwAuthenticate = options.wwwAuthenticate ?? null
    this.resourceMetadataUrl = options.resourceMetadataUrl ?? null
  }
}

const JsonRpcSuccess = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]),
  result: z.unknown(),
})

const JsonRpcFailure = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string(), z.null()]),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }),
})

const JsonRpcResponse = z.union([JsonRpcFailure, JsonRpcSuccess])

type JsonRpcFailure = z.infer<typeof JsonRpcFailure>
type JsonRpcResponse = z.infer<typeof JsonRpcResponse>

export type McpJsonRpcClientOptions = {
  url: string
  headers?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
  maxResponseBytes?: number
}

export type McpListToolsOptions = {
  maxPages?: number
  maxTools?: number
}

export type McpServerIdentity = {
  name?: string
  version?: string
  title?: string
}

export type McpListToolsResult = {
  tools: unknown[]
  truncated: boolean
  serverInfo: McpServerIdentity | null
  instructions: string | null
  capabilities: Record<string, unknown>
  protocolVersion: string | null
}

function isJsonRpcFailure(value: JsonRpcResponse): value is JsonRpcFailure {
  return "error" in value && value.error !== undefined
}

function sseEventPayloads(raw: string): readonly string[] {
  const parser = createSseParser()
  try {
    return [...parser.push(raw), ...parser.finish()].map((message) => message.data)
  } catch {
    return []
  }
}

function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  return JsonRpcResponse.safeParse(value).success
}

function parseEventStreamBody(raw: string, expectedId: number | string | null): JsonRpcResponse | null {
  let firstResponse: JsonRpcResponse | null = null
  for (const payload of sseEventPayloads(raw)) {
    const trimmed = payload.trim()
    if (!trimmed) continue
    let envelope: unknown
    try {
      envelope = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isJsonRpcResponse(envelope)) continue
    if (expectedId !== null && (envelope as { id?: unknown }).id === expectedId) return envelope
    firstResponse = firstResponse ?? envelope
  }
  return firstResponse
}

function parseJsonRpcBody(
  raw: string,
  contentType: string | null,
  expectedId: number | string | null,
): JsonRpcResponse | null {
  if (isEventStream(contentType)) return parseEventStreamBody(raw, expectedId)
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = JsonRpcResponse.safeParse(JSON.parse(trimmed))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readString(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

function toServerIdentity(record: Record<string, unknown> | null): McpServerIdentity | null {
  if (!record) return null
  const name = readString(record, "name")
  const version = readString(record, "version")
  const title = readString(record, "title")
  return {
    ...(name ? { name } : {}),
    ...(version ? { version } : {}),
    ...(title ? { title } : {}),
  }
}

function readStringArray(record: Record<string, unknown> | null, key: string): string[] {
  const value = record?.[key]
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === "string")
}

export function selectModernProtocolVersion(offered: readonly string[]): string | null {
  for (const candidate of SUPPORTED_MCP_PROTOCOL_VERSIONS) {
    if (candidate !== MCP_PROTOCOL_VERSION_MODERN) continue
    if (offered.some((value) => value.trim() === candidate)) return candidate
  }
  return null
}

export function looksLikeModernServerRejection(status: number, body: JsonRpcResponse | null): boolean {
  if (status < 400 || status >= 500) return false
  if (!body || !isJsonRpcFailure(body)) return false
  if (MODERN_JSON_RPC_CODES.includes(body.error.code)) return true
  return supportedVersionsInError(body).length > 0
}

export function supportedVersionsInError(body: JsonRpcResponse | null): string[] {
  if (!body || !isJsonRpcFailure(body)) return []
  return readStringArray(asRecord((body.error as { data?: unknown }).data), "supported")
}

function mcpNameSource(method: string, params: Record<string, unknown> | undefined): string | null {
  const field =
    method === "tools/call" || method === "prompts/get" ? "name" : method === "resources/read" ? "uri" : null
  if (!field) return null
  const value = params?.[field]
  return typeof value === "string" && value.length > 0 ? value : null
}

export function encodeMcpHeaderValue(raw: string): string {
  const plainSafe =
    raw.length > 0 &&
    !(raw.startsWith("=?base64?") && raw.endsWith("?=")) &&
    !/^[ \t]|[ \t]$/.test(raw) &&
    /^[\t\x20-\x7e]*$/.test(raw)
  if (plainSafe) return raw
  return `=?base64?${Buffer.from(raw, "utf8").toString("base64")}?=`
}

function unwrapJsonRpc(body: JsonRpcResponse | null): unknown {
  if (!body) throw new McpProtocolError("Empty MCP response")
  if (isJsonRpcFailure(body)) {
    throw new McpProtocolError(body.error.message || "MCP request failed", { jsonRpcCode: body.error.code })
  }
  const result = asRecord(body.result)
  const resultType = readString(result, "resultType")
  if (resultType && resultType !== "complete") {
    throw new McpProtocolError("The MCP endpoint returned an interim result this client cannot complete")
  }
  return body.result
}

export class McpJsonRpcClient {
  private readonly url: string
  private readonly headers: Record<string, string>
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly maxResponseBytes: number
  private sessionId: string | null = null
  private nextId = 1
  private initialized = false
  private era: McpProtocolEra | null = null
  private serverInfo: McpServerIdentity | null = null
  private instructions: string | null = null
  private capabilities: Record<string, unknown> = {}
  private negotiatedProtocolVersion: string | null = null

  constructor(options: McpJsonRpcClientOptions) {
    this.url = options.url.trim()
    this.headers = normalizeMcpHeaders(options.headers ?? {})
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES
    this.fetchImpl = options.fetchImpl ?? ((url, init) => UrlValidation.safeFetchPinned(String(url), init))
  }

  async initialize(): Promise<void> {
    if (this.initialized) return
    const probe = await this.post(
      {
        jsonrpc: "2.0",
        id: this.takeId(),
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: MCP_CLIENT_INFO,
        },
      },
      true,
      { tolerateClientError: true },
    )
    if (looksLikeModernServerRejection(probe.status, probe.body)) {
      await this.negotiateModern()
      this.initialized = true
      return
    }
    if (!probe.ok) {
      throw new McpTransportError(`MCP endpoint returned HTTP ${probe.status}`, { httpStatus: probe.status })
    }
    const result = asRecord(unwrapJsonRpc(probe.body))
    this.era = "legacy"
    this.serverInfo = toServerIdentity(asRecord(result?.serverInfo))
    this.instructions = readString(result, "instructions")
    this.capabilities = asRecord(result?.capabilities) ?? {}
    this.negotiatedProtocolVersion = readString(result, "protocolVersion")
    await this.notify("notifications/initialized")
    this.initialized = true
  }

  private async negotiateModern(): Promise<void> {
    this.era = "modern"
    this.negotiatedProtocolVersion = MCP_PROTOCOL_VERSION_MODERN
    const discovery = await this.post(
      { jsonrpc: "2.0", id: this.takeId(), method: METHOD_SERVER_DISCOVER, params: {} },
      true,
      { tolerateClientError: true },
    )
    if (!discovery.ok) {
      const offered = supportedVersionsInError(discovery.body)
      if (offered.length === 0) {
        throw new McpTransportError(`MCP endpoint returned HTTP ${discovery.status}`, {
          httpStatus: discovery.status,
        })
      }
      const selected = selectModernProtocolVersion(offered)
      if (!selected) {
        throw new McpProtocolError("The MCP endpoint speaks no protocol revision this deployment implements")
      }
      this.negotiatedProtocolVersion = selected
      return
    }
    const result = asRecord(unwrapJsonRpc(discovery.body))
    const offered = readStringArray(result, "supportedVersions")
    if (offered.length > 0 && !selectModernProtocolVersion(offered)) {
      throw new McpProtocolError("The MCP endpoint speaks no protocol revision this deployment implements")
    }
    this.serverInfo = toServerIdentity(asRecord(asRecord(result?._meta)?.[META_SERVER_INFO]))
    this.instructions = readString(result, "instructions")
    this.capabilities = asRecord(result?.capabilities) ?? {}
  }

  private takeId(): number {
    const id = this.nextId
    this.nextId += 1
    return id
  }

  get protocolEra(): McpProtocolEra | null {
    return this.era
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    await this.initialize()
    return this.request("tools/call", { name, arguments: args })
  }

  async listTools(options?: McpListToolsOptions): Promise<McpListToolsResult> {
    await this.initialize()

    const maxPages = Math.max(1, options?.maxPages ?? DEFAULT_MAX_LIST_PAGES)
    const maxTools = Math.max(1, options?.maxTools ?? DEFAULT_MAX_TOOLS)
    const tools: unknown[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let truncated = false

    for (let page = 0; page < maxPages; page += 1) {
      const result = asRecord(await this.request("tools/list", cursor === undefined ? {} : { cursor }))
      const pageTools = result?.tools
      if (!Array.isArray(pageTools)) {
        throw new McpProtocolError("MCP tools/list did not return a tool array")
      }

      for (const tool of pageTools) {
        if (tools.length >= maxTools) {
          truncated = true
          break
        }
        tools.push(tool)
      }
      if (truncated) break

      const nextCursor = readString(result, "nextCursor")
      if (!nextCursor) return this.buildListResult(tools, false)
      if (seenCursors.has(nextCursor)) {
        truncated = true
        break
      }
      seenCursors.add(nextCursor)
      cursor = nextCursor
      if (page === maxPages - 1) truncated = true
    }

    return this.buildListResult(tools, truncated)
  }

  private buildListResult(tools: unknown[], truncated: boolean): McpListToolsResult {
    return {
      tools,
      truncated,
      serverInfo: this.serverInfo,
      instructions: this.instructions,
      capabilities: this.capabilities,
      protocolVersion: this.negotiatedProtocolVersion,
    }
  }

  private async notify(method: string): Promise<void> {
    await this.post({ jsonrpc: "2.0", method }, false)
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const outcome = await this.post({ jsonrpc: "2.0", id: this.takeId(), method, params }, true)
    if (!outcome.ok) {
      throw new McpTransportError(`MCP endpoint returned HTTP ${outcome.status}`, { httpStatus: outcome.status })
    }
    return unwrapJsonRpc(outcome.body)
  }

  private async readBoundedText(response: Response): Promise<string> {
    const declaredLength = Number(response.headers.get("content-length") ?? Number.NaN)
    if (Number.isFinite(declaredLength) && declaredLength > this.maxResponseBytes) {
      throw new McpProtocolError("MCP response exceeded size limit")
    }
    const raw = await response.text()
    if (raw.length > this.maxResponseBytes) {
      throw new McpProtocolError("MCP response exceeded size limit")
    }
    return raw
  }

  private async post(
    payload: Record<string, unknown>,
    expectBody: boolean,
    options?: { tolerateClientError?: boolean },
  ): Promise<{ ok: boolean; status: number; body: JsonRpcResponse | null }> {
    const modern = this.era === "modern"
    const method = typeof payload.method === "string" ? payload.method : ""
    const version = modern ? (this.negotiatedProtocolVersion ?? MCP_PROTOCOL_VERSION_MODERN) : MCP_PROTOCOL_VERSION
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": MCP_USER_AGENT,
      "MCP-Protocol-Version": version,
      ...this.headers,
    }
    if (modern) {
      const params = { ...(asRecord(payload.params) ?? {}) }
      params._meta = {
        ...(asRecord(params._meta) ?? {}),
        [META_PROTOCOL_VERSION]: version,
        [META_CLIENT_INFO]: MCP_CLIENT_INFO,
        [META_CLIENT_CAPABILITIES]: {},
      }
      payload = { ...payload, params }
      headers["Mcp-Method"] = method
      const name = mcpNameSource(method, params)
      if (name) headers["Mcp-Name"] = encodeMcpHeaderValue(name)
    } else if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId
    }

    let response: Response
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      if (error instanceof UrlValidation.BlockedOutboundTargetError) throw error
      throw new McpTransportError("Could not reach the MCP endpoint")
    }

    if (!modern) {
      const sessionHeader = response.headers.get("mcp-session-id")
      if (sessionHeader) {
        this.sessionId = sessionHeader
      }
    }

    if (response.status === 401 || response.status === 403) {
      const wwwAuthenticate = response.headers.get("www-authenticate")
      throw new McpAuthRequiredError("The MCP endpoint requires authentication", {
        httpStatus: response.status,
        wwwAuthenticate,
        resourceMetadataUrl: parseWwwAuthenticateResourceMetadata(wwwAuthenticate),
      })
    }

    const contentType = response.headers.get("content-type")
    const expectedId = typeof payload.id === "number" || typeof payload.id === "string" ? payload.id : null
    const raw = await this.readBoundedText(response)
    if (!response.ok) {
      const parsed = parseJsonRpcBody(raw, contentType, expectedId)
      if (options?.tolerateClientError) {
        return { ok: false, status: response.status, body: parsed }
      }
      throw new McpTransportError(`MCP endpoint returned HTTP ${response.status}`, { httpStatus: response.status })
    }
    if (!expectBody) {
      return { ok: true, status: response.status, body: null }
    }
    const parsed = parseJsonRpcBody(raw, contentType, expectedId)
    if (!parsed) {
      throw new McpProtocolError("Invalid MCP JSON-RPC response")
    }
    return { ok: true, status: response.status, body: parsed }
  }
}

export function extractMcpToolText(result: unknown): string {
  if (!result || typeof result !== "object") {
    return ""
  }
  const record = result as {
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
  }
  if (record.isError) {
    throw new Error("MCP tool returned an error")
  }
  const textPart = record.content?.find((part) => part.type === "text" && typeof part.text === "string")
  return textPart?.text ?? ""
}
