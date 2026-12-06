import { STYLE_REPLY } from "./style-reply"

type Message = { role: string; content?: unknown }
type ChatBody = { model?: string; messages?: Message[]; stream?: boolean }
type Control = {
  perMessageTokens: number
  contextLimit: number
  forceOverflow: boolean
  summaryDelayMs: number
}
type Entry = {
  at: number
  path: string
  model: string
  stream: boolean
  summary: boolean
  overflow: boolean
  promptTokens: number
  roles: string[]
  system: string[]
  contents: string[]
}

const port = Number(process.env.MOCK_LLM_PORT ?? "0")
if (!Number.isInteger(port) || port <= 0) throw new Error("MOCK_LLM_PORT is not configured")

const DEFAULT_CONTROL: Control = { perMessageTokens: 10, contextLimit: 0, forceOverflow: false, summaryDelayMs: 0 }
let control: Control = { ...DEFAULT_CONTROL }
let entries: Entry[] = []

const SUMMARY_MARKERS = ["for context compaction", "TREAT THAT SUMMARY AS GROUND TRUTH"]

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => (typeof part === "object" && part !== null && "text" in part ? String(part.text) : ""))
    .join("")
}

function summaryText(model: string): string {
  return [
    "## Compaction Summary",
    "",
    "### Session goal",
    "- live context e2e",
    "",
    "### Decisions and constraints",
    "- (none)",
    "",
    "### Files touched",
    "- (none)",
    "",
    "### Key references",
    "- (none)",
    "",
    "### Most recent state",
    `- SUMMARY_BY ${model}`,
  ].join("\n")
}

function replyText(messages: Message[], model: string, summary: boolean): string {
  if (summary) return summaryText(model)
  const last = textOf([...messages].reverse().find((message) => message.role === "user")?.content)
  if (last.includes("STYLE")) return STYLE_REPLY
  if (last.includes("ECHO_SYSTEM")) {
    return messages
      .filter((message) => message.role === "system")
      .map((message) => textOf(message.content))
      .join("\n---\n")
  }
  const conversation = messages.filter((message) => message.role !== "system").length
  return `ACK ${conversation}`
}

function codePointChunks(text: string, size: number): string[] {
  const points = Array.from(text)
  const chunks: string[] = []
  for (let index = 0; index < points.length; index += size) chunks.push(points.slice(index, index + size).join(""))
  return chunks
}

function usageOf(promptTokens: number, text: string): object {
  const completion = Math.max(1, Math.ceil(text.length / 4))
  return { prompt_tokens: promptTokens, completion_tokens: completion, total_tokens: promptTokens + completion }
}

function chunk(created: number, model: string, choices: object[], usage?: object): object {
  return {
    id: "chatcmpl-live",
    object: "chat.completion.chunk",
    created,
    model,
    choices,
    ...(usage ? { usage } : {}),
  }
}

function streamReply(model: string, text: string, usage: object): Response {
  const created = Math.floor(Date.now() / 1000)
  const frames = [
    chunk(created, model, [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]),
    ...codePointChunks(text, 5).map((piece) =>
      chunk(created, model, [{ index: 0, delta: { content: piece }, finish_reason: null }]),
    ),
    chunk(created, model, [{ index: 0, delta: {}, finish_reason: "stop" }]),
    chunk(created, model, [], usage),
  ]
  const body = frames.map((value) => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n"
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function jsonReply(model: string, text: string, usage: object): Response {
  return Response.json({
    id: "chatcmpl-live",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage,
  })
}

function overflowReply(limit: number, tokens: number): Response {
  return Response.json(
    {
      error: {
        message: `This model's maximum context length is ${limit} tokens. However, your messages resulted in ${tokens} tokens.`,
        type: "invalid_request_error",
        param: "messages",
        code: "context_length_exceeded",
      },
    },
    { status: 400 },
  )
}

async function chat(path: string, body: ChatBody): Promise<Response> {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const model = body.model ?? "unknown"
  const summary = messages.some((message) => SUMMARY_MARKERS.some((marker) => textOf(message.content).includes(marker)))
  const conversation = messages.filter((message) => message.role !== "system").length
  const promptTokens = summary ? 100 : control.perMessageTokens * conversation
  const overflow =
    !summary && (control.forceOverflow || (control.contextLimit > 0 && promptTokens > control.contextLimit))
  entries = [
    ...entries,
    {
      at: Date.now(),
      path,
      model,
      stream: body.stream === true,
      summary,
      overflow,
      promptTokens,
      roles: messages.map((message) => message.role),
      system: messages.filter((message) => message.role === "system").map((message) => textOf(message.content)),
      contents: messages.map((message) => textOf(message.content)),
    },
  ]
  if (overflow) return overflowReply(control.contextLimit, promptTokens)
  if (summary && control.summaryDelayMs > 0) await Bun.sleep(control.summaryDelayMs)
  const text = replyText(messages, model, summary)
  const usage = usageOf(promptTokens, text)
  return body.stream === true ? streamReply(model, text, usage) : jsonReply(model, text, usage)
}

function applyControl(update: Record<string, unknown>): Control {
  const number = (key: keyof Control): number | undefined =>
    typeof update[key] === "number" && Number.isFinite(update[key]) && (update[key] as number) >= 0
      ? (update[key] as number)
      : undefined
  return {
    perMessageTokens: number("perMessageTokens") ?? control.perMessageTokens,
    contextLimit: number("contextLimit") ?? control.contextLimit,
    summaryDelayMs: number("summaryDelayMs") ?? control.summaryDelayMs,
    forceOverflow: typeof update.forceOverflow === "boolean" ? update.forceOverflow : control.forceOverflow,
  }
}

Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/__log") return Response.json({ control, entries })
    if (url.pathname === "/__reset" && request.method === "POST") {
      control = { ...DEFAULT_CONTROL }
      entries = []
      return Response.json({ control })
    }
    if (url.pathname === "/__control" && request.method === "POST") {
      control = applyControl((await request.json()) as Record<string, unknown>)
      return Response.json({ control })
    }
    if (url.pathname.endsWith("/models")) {
      return Response.json({
        data: [
          { id: "mock-small", object: "model" },
          { id: "mock-compactor", object: "model" },
        ],
      })
    }
    if (url.pathname.endsWith("/chat/completions") && request.method === "POST") {
      return chat(url.pathname, (await request.json()) as ChatBody)
    }
    entries = [
      ...entries,
      {
        at: Date.now(),
        path: `UNHANDLED ${request.method} ${url.pathname}`,
        model: "",
        stream: false,
        summary: false,
        overflow: false,
        promptTokens: 0,
        roles: [],
        system: [],
        contents: [],
      },
    ]
    return Response.json({ error: { message: "not found", type: "invalid_request_error" } }, { status: 404 })
  },
})
