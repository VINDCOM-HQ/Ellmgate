type Message = { role: string; content?: unknown }
type ChatBody = { messages: Message[]; stream?: boolean; tools?: { function: { name: string } }[] }

const port = Number(process.env.MOCK_LLM_PORT ?? "0")
if (!Number.isInteger(port) || port <= 0) throw new Error("MOCK_LLM_PORT is not configured")

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => (typeof part === "object" && part !== null && "text" in part ? String(part.text) : ""))
    .join("")
}

function chunk(created: number, choices: object[], usage?: object): object {
  return {
    id: "chatcmpl-e2e",
    object: "chat.completion.chunk",
    created,
    model: "mock-model",
    choices,
    ...(usage ? { usage } : {}),
  }
}

function stream(chunks: object[]): Response {
  const body = chunks.map((value) => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n"
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function reply(body: ChatBody): Response {
  const created = Math.floor(Date.now() / 1000)
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  const lastUser = body.messages.map((message) => message.role).lastIndexOf("user")
  const directive = textOf(body.messages[lastUser]?.content).match(/TOOL:(\w+) (\{.*\})/s)
  const results = body.messages.slice(lastUser + 1).filter((message) => message.role === "tool")
  if (results.length === 0 && directive) {
    const call = {
      index: 0,
      id: `call_${created}`,
      type: "function",
      function: { name: directive[1], arguments: directive[2] },
    }
    return stream([
      chunk(created, [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }]),
      chunk(created, [{ index: 0, delta: {}, finish_reason: "tool_calls" }]),
      chunk(created, [], usage),
    ])
  }
  const text = results.length > 0 ? `TOOL_RESULT_SEEN(${textOf(results[0]?.content).length} chars)` : "NO_TOOL"
  return stream([
    chunk(created, [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }]),
    chunk(created, [{ index: 0, delta: {}, finish_reason: "stop" }]),
    chunk(created, [], usage),
  ])
}

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "mock-model", object: "model" }] })
    return reply((await request.json()) as ChatBody)
  },
})
