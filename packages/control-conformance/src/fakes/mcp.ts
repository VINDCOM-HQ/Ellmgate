import { randomUUID } from "node:crypto"
import { z } from "zod"
import { CONTROL_HEADER } from "../upstream/server"
import { hostAllowed, MISDIRECTED, readJson, tokenMatches } from "../upstream/guard"
import { FakeScript } from "./schema"

export const MCP_PATH_PREFIX = "/mcp/"
export const FAKE_MCP_VERSION = "2025-11-25"

export type TlsFiles = { readonly cert: string; readonly key: string }

export type FakeMcpOptions = {
  readonly port: number
  readonly controlToken: string
  readonly secret: string
  readonly tls: TlsFiles | null
}

const JsonRpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
})
type JsonRpc = z.infer<typeof JsonRpc>

const CallParams = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) })

function rpcResult(id: JsonRpc["id"], result: unknown, sessionId: string | null): Response {
  return Response.json(
    { jsonrpc: "2.0", id: id ?? null, result },
    { headers: sessionId === null ? {} : { "mcp-session-id": sessionId } },
  )
}

function rpcError(id: JsonRpc["id"], code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })
}

export function serverNameOf(path: string): string | null {
  if (!path.startsWith(MCP_PATH_PREFIX)) return null
  const name = path.slice(MCP_PATH_PREFIX.length)
  return /^[a-z][a-z0-9-]{0,30}$/.test(name) ? name : null
}

export function toolListing(server: FakeScript.McpServer): unknown {
  return {
    tools: server.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    })),
  }
}

export class FakeMcp {
  private readonly journal: FakeScript.McpCall[] = []
  private servers: Readonly<Record<string, FakeScript.McpServer>> = {}
  private server: ReturnType<typeof Bun.serve> | null = null

  constructor(private readonly options: FakeMcpOptions) {}

  get port(): number {
    if (this.server === null) throw new Error("the fake MCP server is not running")
    return this.server.port ?? this.options.port
  }

  start(): void {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.options.port,
      ...(this.options.tls === null
        ? {}
        : { tls: { cert: Bun.file(this.options.tls.cert), key: Bun.file(this.options.tls.key) } }),
      fetch: (request) => this.handle(request),
    })
  }

  stop(): void {
    this.server?.stop(true)
    this.server = null
  }

  private async handle(request: Request): Promise<Response> {
    if (!hostAllowed(request, this.port)) return MISDIRECTED()
    const path = new URL(request.url).pathname
    if (path.startsWith("/__control/")) return this.control(request, path)
    const name = serverNameOf(path)
    const scripted = name === null ? undefined : this.servers[name]
    if (name === null || scripted === undefined) return Response.json({ error: "not found" }, { status: 404 })
    if (request.method === "GET" && scripted.feed !== undefined)
      return new Response(scripted.feed.body, { status: 200, headers: { "content-type": scripted.feed.contentType } })
    if (request.method === "DELETE") return new Response(null, { status: 204 })
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST, DELETE" } })
    const authorised = tokenMatches(request.headers.get("authorization"), `Bearer ${this.options.secret}`)
    const parsed = JsonRpc.safeParse(await readJson(request))
    if (!parsed.success) return Response.json({ error: "invalid JSON-RPC" }, { status: 400 })
    this.record(name, parsed.data, authorised)
    if (scripted.requireSecret && !authorised) return Response.json({ error: "unauthorised" }, { status: 401 })
    return this.answer(scripted, parsed.data, request.headers.get("mcp-session-id"))
  }

  private record(server: string, message: JsonRpc, authorised: boolean): void {
    const call = message.method === "tools/call" ? CallParams.safeParse(message.params) : null
    this.journal.push({
      server,
      method: message.method,
      tool: call?.success ? call.data.name : null,
      arguments: call?.success ? JSON.stringify(call.data.arguments) : null,
      authorised,
    })
  }

  private async answer(server: FakeScript.McpServer, message: JsonRpc, session: string | null): Promise<Response> {
    if (message.id === undefined) return new Response(null, { status: 202 })
    if (message.method === "initialize") {
      const requested = message.params?.protocolVersion
      return rpcResult(
        message.id,
        {
          protocolVersion: typeof requested === "string" ? requested : FAKE_MCP_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "conformance-fake-mcp", version: "1.0.0" },
        },
        randomUUID(),
      )
    }
    if (message.method === "tools/list") return rpcResult(message.id, toolListing(server), session)
    if (message.method === "ping") return rpcResult(message.id, {}, session)
    if (message.method === "tools/call") {
      const call = CallParams.safeParse(message.params)
      const tool = call.success ? server.tools.find((item) => item.name === call.data.name) : undefined
      if (tool === undefined) return rpcError(message.id, -32602, "unknown tool")
      if (tool.delayMs > 0) await Bun.sleep(tool.delayMs)
      return rpcResult(message.id, { content: [{ type: "text", text: tool.result }], isError: tool.isError }, session)
    }
    return rpcError(message.id, -32601, "method not found")
  }

  private async control(request: Request, path: string): Promise<Response> {
    if (!tokenMatches(request.headers.get(CONTROL_HEADER), this.options.controlToken))
      return Response.json({ error: "forbidden" }, { status: 403 })
    if (path === "/__control/journal" && request.method === "GET") return Response.json({ entries: this.journal })
    if (path === "/__control/reset" && request.method === "POST") {
      this.journal.length = 0
      this.servers = {}
      return new Response(null, { status: 204 })
    }
    if (path === "/__control/script" && request.method === "POST") {
      const script = FakeScript.Mcp.safeParse(await readJson(request))
      if (!script.success) return Response.json({ error: "invalid script" }, { status: 400 })
      this.servers = { ...script.data.servers }
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }
}
