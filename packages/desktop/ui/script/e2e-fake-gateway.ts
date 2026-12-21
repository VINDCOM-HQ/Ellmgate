import { z } from "zod"
import { COMPACTION_CONFIRMED, COMPACTION_FIRST_PROMPT, COMPACTION_FOLLOWUP } from "../e2e/support/compaction-turn"
import { THINKING_PROMPT, THINKING_REPLY, THINKING_TEXT } from "../e2e/support/turn-thinking"
import {
  BROWSER_CONTEXT_PNG,
  BROWSER_CONTEXT_REPLY,
  BROWSER_CONTEXT_TEXT,
  MODEL_SESSION_VIEW_ADDRESS,
  MODEL_SESSION_VIEW_PROMPT,
  TERMINAL_COMMAND_PROMPT,
  TERMINAL_COMMAND_REPLY,
} from "../e2e/support/model-session-view"
import { CHANGE_REVIEW_PROMPT, CHANGE_REVIEW_REPLY } from "../e2e/support/change-review"
import { TEST_LIMITS, TEST_MODELS, TEST_PROVIDER } from "../e2e/support/test-models"
import {
  ASSISTANT_INTERACTION_CUSTOM,
  ASSISTANT_INTERACTION_NOTE,
  ASSISTANT_INTERACTION_PROMPT,
  ASSISTANT_INTERACTION_REPLY,
  ASSISTANT_QUESTIONS,
} from "../e2e/support/assistant-interaction"

export const FAKE_REPLY = "Scripted e2e reply."
export const ECHO_INSTRUCTION = /Reply with exactly:\s*(\S+)/

const TURNS_PATH = /^\/api\/v1\/sessions\/[^/]+\/turns$/
const CHARS_PER_TOKEN = 4

const TurnMessage = z.object({
  role: z.string(),
  content: z.string().nullish(),
  attachments: z.array(z.object({ mimeType: z.string(), dataBase64: z.string() })).optional(),
})
const TurnTool = z.object({ function: z.object({ name: z.string() }).optional() }).passthrough()
const TurnBody = z.object({ messages: z.array(TurnMessage), tools: z.array(TurnTool).optional() })
type TurnBody = z.infer<typeof TurnBody>

export type FakeGateway = { url: string; token: string; stop: () => void }

export function scriptedReply(body: TurnBody): string {
  const lastUser = body.messages.findLast((message) => message.role === "user")
  if (lastUser?.content === COMPACTION_FOLLOWUP) {
    const summary = body.messages.some((message) => message.role === "assistant" && message.content === FAKE_REPLY)
    const earlierPrompt = body.messages.some((message) => message.role === "user" && message.content === COMPACTION_FIRST_PROMPT)
    return summary && !earlierPrompt ? COMPACTION_CONFIRMED : FAKE_REPLY
  }
  if (lastUser?.content?.includes(BROWSER_CONTEXT_TEXT) &&
    lastUser.content.includes("HTTP errors observed 1") &&
    lastUser.attachments?.some((attachment) => attachment.mimeType === "image/png" && attachment.dataBase64 === BROWSER_CONTEXT_PNG)) {
    return BROWSER_CONTEXT_REPLY
  }
  if (lastUser?.content === TERMINAL_COMMAND_PROMPT) return TERMINAL_COMMAND_REPLY
  const echoed = ECHO_INSTRUCTION.exec(lastUser?.content ?? "")?.[1]
  return echoed ?? FAKE_REPLY
}

export function promptTokens(body: TurnBody): number {
  const characters = body.messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0)
  return Math.max(1, Math.ceil(characters / CHARS_PER_TOKEN))
}

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

function interactionTurn(exchanges: readonly { role: string; content?: string | null }[]): string | undefined {
  const lastUser = exchanges.findLastIndex((message) => message.role === "user")
  if (exchanges[lastUser]?.content !== ASSISTANT_INTERACTION_PROMPT) return undefined
  const replies = exchanges.slice(lastUser + 1).filter((message) => message.role === "tool")
  const todos = [
    { id: "scope", content: "Identify release scope", status: "completed", priority: "medium" },
    { id: "answers", content: "Collect release decisions", status: replies.length >= 2 ? "completed" : "in_progress", priority: "medium" },
    { id: "draft", content: "Draft rollout notes", status: "pending", priority: "medium" },
  ]
  const calls = [
    { name: "todowrite", args: { todos } },
    { name: "question", args: { questions: ASSISTANT_QUESTIONS } },
    { name: "todowrite", args: { todos } },
  ]
  const next = calls[replies.length]
  if (next) return [
    frame("turn.tool_call.requested", { id: `call_e2e_${replies.length}`, name: next.name, arguments: JSON.stringify(next.args) }),
    frame("turn.finished", { finishReason: "tool_calls" }),
  ].join("")
  const answers = replies.map(({ content }) => content ?? "").join("\n")
  const expected = ["Preview", "Unit tests", "Browser tests", ASSISTANT_INTERACTION_CUSTOM, ASSISTANT_INTERACTION_NOTE]
  const confirmed = expected.every((value) => answers.includes(value))
  return [
    frame("turn.text.appended", { content: confirmed ? ASSISTANT_INTERACTION_REPLY : "Some answers did not reach the model." }),
    frame("turn.finished", { finishReason: "stop" }),
  ].join("")
}

function editTurn(exchanges: TurnBody["messages"]): string | undefined {
  const lastUser = exchanges.findLastIndex((message) => message.role === "user")
  if (exchanges[lastUser]?.content !== CHANGE_REVIEW_PROMPT) return undefined
  const replies = exchanges.slice(lastUser + 1).filter((message) => message.role === "tool")
  const calls = [
    { name: "edit", args: { filePath: "README.md", oldString: "# e2e", newString: "# Reviewed by the engine" } },
    { name: "write", args: { filePath: "review-note.txt", content: "Created by the engine.\n" } },
  ]
  const next = calls[replies.length]
  if (next) return [
    frame("turn.tool_call.requested", { id: `call_review_${replies.length}`, name: next.name, arguments: JSON.stringify(next.args) }),
    frame("turn.finished", { finishReason: "tool_calls" }),
  ].join("")
  return [
    frame("turn.text.appended", { content: CHANGE_REVIEW_REPLY }),
    frame("turn.finished", { finishReason: "stop" }),
  ].join("")
}

function sessionViewTurn(body: TurnBody): string | undefined {
  const lastUser = body.messages.findLastIndex((message) => message.role === "user")
  if (body.messages[lastUser]?.content !== MODEL_SESSION_VIEW_PROMPT) return undefined
  if (!body.tools?.some((tool) => tool.function?.name === "session_view")) return undefined
  if (body.messages.slice(lastUser + 1).some((message) => message.role === "tool")) return undefined
  return [
    frame("turn.tool_call.requested", {
      id: "call_preview",
      name: "session_view",
      arguments: JSON.stringify({ view: "browser", url: MODEL_SESSION_VIEW_ADDRESS }),
    }),
    frame("turn.finished", { finishReason: "tool_calls" }),
  ].join("")
}

export function turnStream(body: TurnBody): string {
  const lastUser = body.messages.findLastIndex((message) => message.role === "user")
  if (body.messages[lastUser]?.content === THINKING_PROMPT) {
    if (body.messages.slice(lastUser + 1).some((message) => message.role === "tool")) {
      return frame("turn.text.appended", { content: THINKING_REPLY }) + frame("turn.finished", { finishReason: "stop" })
    }
    return [
      frame("turn.reasoning.appended", { thinking: THINKING_TEXT }),
      frame("turn.tool_call.requested", {
        id: "handoff_check",
        name: "question",
        arguments: JSON.stringify({ questions: [ASSISTANT_QUESTIONS[0]] }),
      }),
      frame("turn.finished", { finishReason: "tool_calls" }),
    ].join("")
  }
  const preview = sessionViewTurn(body)
  if (preview) return preview
  const edit = editTurn(body.messages)
  if (edit) return edit
  const interaction = interactionTurn(body.messages)
  if (interaction) return interaction
  const reply = scriptedReply(body)
  return [
    frame("turn.text.appended", { content: reply }),
    frame("turn.usage.reported", {
      promptTokens: promptTokens(body),
      completionTokens: Math.ceil(reply.length / CHARS_PER_TOKEN),
    }),
    frame("turn.finished", { finishReason: "stop" }),
  ].join("")
}

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: code, status } }, { status, headers: { "x-ellmgate-error-code": code } })

async function readTurn(request: Request): Promise<TurnBody | undefined> {
  const parsed = TurnBody.safeParse(await request.json().catch(() => undefined))
  return parsed.success ? parsed.data : undefined
}

export async function answerGatewayRequest(request: Request, token: string): Promise<Response> {
  const path = new URL(request.url).pathname
  if (request.method !== "POST" || !TURNS_PATH.test(path)) return refusal(404, "not_found")
  if (request.headers.get("authorization") !== `Bearer ${token}`) return refusal(401, "unauthorized")
  const body = await readTurn(request)
  if (!body) return refusal(400, "invalid_request")
  return new Response(turnStream(body), {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}

export function developerProviders(): Record<string, unknown> {
  const models = Object.fromEntries(
    TEST_MODELS.map((model) => [
      model.id,
      { name: model.name, limit: { context: TEST_LIMITS.contextTokens, output: TEST_LIMITS.outputTokens } },
    ]),
  )
  return { [TEST_PROVIDER.id]: { name: TEST_PROVIDER.name, defaultModel: TEST_MODELS[0]?.id, models } }
}

export function fakeModelEnvironment(gateway: Pick<FakeGateway, "url" | "token">): Record<string, string> {
  return {
    ELLMGATE_GATEWAY_URL: gateway.url,
    ELLMGATE_ALLOW_LOCAL_HTTP: "true",
    ELLMGATE_GATEWAY_TOKEN: gateway.token,
    ELLMGATE_DEV_PROVIDERS: JSON.stringify(developerProviders()),
  }
}

export function startFakeGateway(hostname: string): FakeGateway {
  const token = crypto.randomUUID()
  const server = Bun.serve({ hostname, port: 0, fetch: (request) => answerGatewayRequest(request, token) })
  return { url: `http://${hostname}:${server.port}`, token, stop: () => server.stop(true) }
}
