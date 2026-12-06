import { randomUUID } from "node:crypto"
import { z } from "zod"
import { ControlCase } from "../case/schema"
import { AnthropicReply, OpenAiReply, type Reply } from "./reply"
import { hostAllowed, MISDIRECTED, tokenMatches } from "./guard"
import { AUXILIARY_MODEL_PREFIX, ScriptBook, TITLE_MODEL_ID, TITLE_REPLY } from "./script"
import { EMBEDDING_DIMENSIONS, embeddingVector } from "./embedding-vector"

export type UpstreamProvider = ControlCase.Provider

export const JournalEntrySchema = z.strictObject({
  seq: z.number().int(),
  provider: ControlCase.Provider,
  path: z.string(),
  model: z.string(),
  stream: z.boolean(),
  body: z.string(),
  status: z.number().int(),
  auxiliary: z.boolean(),
})
export type JournalEntry = z.infer<typeof JournalEntrySchema>

export const JournalSchema = z.strictObject({ entries: z.array(JournalEntrySchema) })

export type RelayTargets = Readonly<Record<UpstreamProvider, string>>

export type UpstreamOptions = {
  readonly port: number
  readonly controlToken: string
  readonly relay: RelayTargets | null
}

export const CONTROL_HEADER = "x-conformance-control"

type Route = {
  readonly provider: UpstreamProvider
  readonly relayPath: string
  readonly embeddings: boolean
  readonly relayOnly?: boolean
}

export { EMBEDDING_DIMENSIONS, embeddingVector }

export { AUXILIARY_MODEL_PREFIX }

export function isAuxiliaryModel(model: string): boolean {
  return model === TITLE_MODEL_ID || model.startsWith(AUXILIARY_MODEL_PREFIX)
}

const ROUTES: Readonly<Record<string, Route>> = {
  "/openai/v1/chat/completions": { provider: "openai", relayPath: "/v1/chat/completions", embeddings: false },
  "/openai/v1/embeddings": { provider: "openai", relayPath: "/v1/embeddings", embeddings: true },
  "/openai/v1/responses": { provider: "openai", relayPath: "/v1/responses", embeddings: false, relayOnly: true },
  "/anthropic/v1/messages": { provider: "anthropic", relayPath: "/v1/messages", embeddings: false },
}

const EmbeddingsBody = z.object({ input: z.union([z.string(), z.array(z.string())]) }).passthrough()

export function embeddingsReply(body: unknown, model: string): Response {
  const parsed = EmbeddingsBody.safeParse(body)
  if (!parsed.success) return Response.json({ error: { message: "invalid embeddings body" } }, { status: 400 })
  const inputs = typeof parsed.data.input === "string" ? [parsed.data.input] : parsed.data.input
  return Response.json({
    object: "list",
    model,
    data: inputs.map((text, index) => ({ object: "embedding", index, embedding: embeddingVector(text) })),
    usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 },
  })
}

const FORWARDED_HEADERS = [
  "authorization",
  "x-api-key",
  "anthropic-version",
  "anthropic-beta",
  "content-type",
  "accept",
]

const RequestBody = z.object({ model: z.string().default(""), stream: z.boolean().default(false) }).passthrough()

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function encodeFrames(frames: readonly string[], delayMs: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      for (const frame of frames) {
        if (delayMs > 0) await Bun.sleep(delayMs)
        controller.enqueue(encoder.encode(frame))
      }
      controller.close()
    },
  })
}

function scriptedResponse(
  provider: UpstreamProvider,
  reply: ControlCase.ScriptedReply,
  model: string,
  stream: boolean,
): Response {
  if (reply.status !== undefined) {
    return Response.json(
      { error: { type: "conformance_scripted_error", message: "scripted upstream failure" } },
      { status: reply.status },
    )
  }
  const shape: Reply = reply
  const id = `${provider === "openai" ? "chatcmpl" : "msg"}_${randomUUID().replaceAll("-", "")}`
  if (!stream) {
    const body =
      provider === "openai" ? OpenAiReply.complete(shape, model, id) : AnthropicReply.complete(shape, model, id)
    return Response.json(body)
  }
  const frames = provider === "openai" ? OpenAiReply.stream(shape, model, id) : AnthropicReply.stream(shape, model, id)
  return new Response(encodeFrames(frames, reply.chunkSize === undefined ? 0 : 5), {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}

async function relayResponse(target: string, relayPath: string, request: Request, body: string): Promise<Response> {
  const headers = new Headers()
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  const upstream = await fetch(`${target}${relayPath}`, {
    method: "POST",
    headers,
    body,
    redirect: "manual",
  })
  const responseHeaders = new Headers()
  const contentType = upstream.headers.get("content-type")
  if (contentType !== null) responseHeaders.set("content-type", contentType)
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders })
}

export class Upstream {
  private readonly journal: JournalEntry[] = []
  private readonly book = new ScriptBook()
  private server: ReturnType<typeof Bun.serve> | null = null

  constructor(private readonly options: UpstreamOptions) {}

  get url(): string {
    if (this.server === null) throw new Error("the upstream is not running")
    return `http://127.0.0.1:${this.server.port}`
  }

  start(): void {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.options.port,
      idleTimeout: 120,
      fetch: (request) => this.handle(request),
    })
  }

  stop(): void {
    this.server?.stop(true)
    this.server = null
  }

  private authorised(request: Request): boolean {
    return tokenMatches(request.headers.get(CONTROL_HEADER), this.options.controlToken)
  }

  private async handle(request: Request): Promise<Response> {
    if (!hostAllowed(request, this.server?.port ?? this.options.port)) return MISDIRECTED()
    const path = new URL(request.url).pathname
    if (path.startsWith("/__control/")) return this.control(request, path)
    const route = ROUTES[path]
    if (route === undefined || request.method !== "POST") return Response.json({ error: "not found" }, { status: 404 })
    const body = await request.text()
    const parsed = RequestBody.safeParse(parseJson(body))
    if (!parsed.success) return Response.json({ error: "invalid request body" }, { status: 400 })
    const response = await this.respond(route, request, body, parsed.data.model, parsed.data.stream)
    this.journal.push({
      seq: this.journal.length + 1,
      provider: route.provider,
      path,
      model: parsed.data.model,
      stream: parsed.data.stream,
      body,
      status: response.status,
      auxiliary: isAuxiliaryModel(parsed.data.model),
    })
    return response
  }

  private async respond(
    route: Route,
    request: Request,
    body: string,
    model: string,
    stream: boolean,
  ): Promise<Response> {
    const { provider } = route
    if (this.options.relay !== null) return relayResponse(this.options.relay[provider], route.relayPath, request, body)
    if (route.relayOnly === true)
      return Response.json(
        { error: { type: "conformance_unscripted", message: "the scripted provider answers Chat Completions only" } },
        { status: 404 },
      )
    if (route.embeddings) return embeddingsReply(parseJson(body), model)
    if (model === TITLE_MODEL_ID)
      return scriptedResponse(provider, ControlCase.ScriptedReply.parse({ text: TITLE_REPLY }), model, stream)
    const reply = this.book.take(model, body)
    if (reply === null) {
      return Response.json(
        { error: { type: "conformance_unscripted", message: `no scripted reply for ${model}` } },
        { status: 500 },
      )
    }
    if (reply.delayMs > 0) await Bun.sleep(reply.delayMs)
    return scriptedResponse(provider, reply, model, stream)
  }

  private async control(request: Request, path: string): Promise<Response> {
    if (!this.authorised(request)) return Response.json({ error: "forbidden" }, { status: 403 })
    if (path === "/__control/journal" && request.method === "GET") return Response.json({ entries: this.journal })
    if (path === "/__control/reset" && request.method === "POST") {
      this.journal.length = 0
      this.book.clear()
      return new Response(null, { status: 204 })
    }
    if (path === "/__control/script" && request.method === "POST") {
      const replies = z.array(ControlCase.ScriptedReply).safeParse(await request.json())
      if (!replies.success) return Response.json({ error: "invalid script" }, { status: 400 })
      this.book.load(replies.data)
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }
}
