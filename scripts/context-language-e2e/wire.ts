import { CONTEXT, engine, gateway, parseJson, sseEvents, type Reply } from "./lib"

export type Turn = { status: number; text: string; reply: Reply }

export async function newGatewaySession(token = CONTEXT.token): Promise<string> {
  const created = await gateway("POST", "/api/v1/sessions", { title: "live e2e" }, token)
  const id = (created.json as { id?: string } | null)?.id
  if (created.status !== 201 && created.status !== 200) throw new Error(`session create failed ${created.status}`)
  if (!id) throw new Error("session create returned no id")
  return id
}

export function nativeText(reply: Reply): string {
  return sseEvents(reply.text)
    .filter((frame) => frame.event === "delta")
    .map((frame) => String(parseJson(frame.data)?.content ?? ""))
    .join("")
}

export async function nativeTurn(
  sessionId: string,
  messages: { role: string; content: string }[],
  model = CONTEXT.small_model,
  token = CONTEXT.token,
): Promise<Turn> {
  const reply = await gateway("POST", "/api/v1/chat", { session_id: sessionId, model, messages }, token)
  return { status: reply.status, text: nativeText(reply), reply }
}

function openAiStreamText(reply: Reply): string {
  return sseEvents(reply.text)
    .map((frame) => parseJson(frame.data))
    .map((chunk) => {
      const choices = (chunk?.choices as { delta?: { content?: string } }[] | undefined) ?? []
      return choices.map((choice) => choice.delta?.content ?? "").join("")
    })
    .join("")
}

function openAiJsonText(reply: Reply): string {
  const choices = (reply.json as { choices?: { message?: { content?: string } }[] } | null)?.choices ?? []
  return choices.map((choice) => choice.message?.content ?? "").join("")
}

export async function completionsTurn(text: string, stream: boolean, model = CONTEXT.small_model): Promise<Turn> {
  const reply = await gateway("POST", "/v1/chat/completions", {
    model,
    stream,
    messages: [{ role: "user", content: text }],
  })
  return { status: reply.status, text: stream ? openAiStreamText(reply) : openAiJsonText(reply), reply }
}

function responsesStreamText(reply: Reply): { deltas: string; done: string } {
  const events = sseEvents(reply.text).map((frame) => ({ event: frame.event, data: parseJson(frame.data) }))
  const deltas = events
    .filter((item) => (item.data?.type ?? item.event) === "response.output_text.delta")
    .map((item) => String(item.data?.delta ?? ""))
    .join("")
  const done = events
    .filter((item) => (item.data?.type ?? item.event) === "response.output_text.done")
    .map((item) => String(item.data?.text ?? ""))
    .join("")
  return { deltas, done }
}

function responsesJsonText(reply: Reply): string {
  const output = (reply.json as { output?: { content?: { type?: string; text?: string }[] }[] } | null)?.output ?? []
  return output
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text ?? "")
    .join("")
}

export async function responsesTurn(
  text: string,
  stream: boolean,
  model = CONTEXT.small_model,
): Promise<Turn & { done?: string }> {
  const reply = await gateway("POST", "/v1/responses", { model, stream, input: text })
  if (!stream) return { status: reply.status, text: responsesJsonText(reply), reply }
  const parsed = responsesStreamText(reply)
  return { status: reply.status, text: parsed.deltas, done: parsed.done, reply }
}

export async function newEngineSession(workspace = CONTEXT.directory): Promise<string> {
  const created = await engine("POST", "/api/v1/sessions", {}, workspace)
  const id = (created.json as { id?: string } | null)?.id
  if (!id) throw new Error(`engine session create failed ${created.status}`)
  return id
}

export type EngineTurn = {
  status: number
  text: string
  error: Record<string, unknown> | null
  info: Record<string, unknown>
}

export async function engineTurn(
  sessionId: string,
  text: string,
  model = CONTEXT.small_model,
  workspace = CONTEXT.directory,
): Promise<EngineTurn> {
  const reply = await engine(
    "POST",
    `/api/v1/sessions/${sessionId}/messages`,
    {
      model: { providerId: "openai-compatible", modelId: model },
      blocks: [{ type: "text", text }],
    },
    workspace,
  )
  const info = (reply.json ?? {}) as Record<string, unknown>
  const blocks = (info.blocks as { type?: string; text?: string }[] | undefined) ?? []
  return {
    status: reply.status,
    text: blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join(""),
    error: (info.error as Record<string, unknown> | undefined) ?? null,
    info,
  }
}
