import { randomUUID } from "node:crypto"
import { z } from "zod"
import { HeaderCheck } from "../case/header-check"
import type { TurnAttachment } from "../runner/attachments"
import { ERROR_CODE_HEADER, type ToolCallSeen } from "../runner/outcome"
import { DEVICE_PROOF_HEADER, type DeviceKey, signProof } from "./device-proof"
import { type ApprovalReply, NO_TURN_FACTS, type TurnFacts, approvalTracker, frameReader } from "./approvals"

export const NOT_A_STREAM = "conformance_webui_reply_not_streamed"

export const WEBUI_CLIENT_HEADER = "webui/0.0.0-conformance; api=1"

export function declaredClientHeader(client: string): string {
  return `${client}/0.0.0-conformance; api=1`
}

export type WebuiCaller = {
  readonly gatewayUrl: string
  readonly accessToken: string
  readonly deviceKey: DeviceKey
  readonly now?: () => number
}

export type WebuiTurn = {
  readonly modelId: string
  readonly providerId: string
  readonly messages: readonly { readonly role: string; readonly content: string }[]
  readonly maxTokens: number
  readonly mcpNames?: readonly string[]
  readonly attachments?: readonly TurnAttachment[]
  readonly declaredClient?: string
  readonly toolPreferences?: Readonly<Record<string, boolean>>
  readonly personaName?: string
  readonly skillNames?: readonly string[]
  readonly declarativePluginNames?: readonly string[]
  readonly systemOverride?: string
  readonly approvalReplies?: readonly ApprovalReply[]
}

function namedList(field: string, names: readonly string[] | undefined): Record<string, string[]> {
  return names === undefined || names.length === 0 ? {} : { [field]: [...names] }
}

export function turnBody(turn: WebuiTurn): Record<string, unknown> {
  return {
    model: turn.modelId,
    providerId: turn.providerId,
    maxTokens: turn.maxTokens,
    messages: turn.messages.map((message) => ({ role: message.role, content: message.content })),
    ...namedList("mcpNames", turn.mcpNames),
    ...(turn.attachments === undefined || turn.attachments.length === 0 ? {} : { attachments: [...turn.attachments] }),
    ...(turn.toolPreferences === undefined || Object.keys(turn.toolPreferences).length === 0
      ? {}
      : { toolPreferences: { ...turn.toolPreferences } }),
    ...(turn.personaName === undefined ? {} : { personaName: turn.personaName }),
    ...namedList("skillNames", turn.skillNames),
    ...namedList("declarativePluginNames", turn.declarativePluginNames),
    ...(turn.systemOverride === undefined ? {} : { systemOverride: turn.systemOverride }),
  }
}

export type WebuiResult = {
  readonly status: number
  readonly errorCode: string | null
  readonly reply: string
  readonly toolCalls: readonly ToolCallSeen[]
  readonly headers: HeaderCheck.Seen
  readonly facts?: TurnFacts
}

const SessionWrapped = z.object({ data: z.object({ id: z.string().min(1) }).passthrough() }).passthrough()
const SessionBare = z.object({ id: z.string().min(1) }).passthrough()
const TextDelta = z.object({ content: z.string() })
const ToolCall = z.object({ name: z.string(), arguments: z.string() })
const Failure = z.object({ code: z.string(), message: z.string() })
const ErrorBody = z.object({ error: z.object({ code: z.string().nullable().optional() }).passthrough() }).passthrough()

export function webuiRequestHeaders(
  caller: WebuiCaller,
  method: string,
  url: string,
  client = WEBUI_CLIENT_HEADER,
): Headers {
  return new Headers({
    Authorization: `Bearer ${caller.accessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "x-ellmgate-client": client,
    "x-request-id": randomUUID(),
    "Idempotency-Key": randomUUID(),
    [DEVICE_PROOF_HEADER]: signProof(caller.deviceKey, method, url, caller.accessToken, (caller.now ?? Date.now)()),
  })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseTurnStream(body: string): Omit<WebuiResult, "status" | "headers"> {
  const pieces: string[] = []
  const toolCalls: ToolCallSeen[] = []
  let errorCode: string | null = null
  let event = ""
  for (const line of body.split("\n")) {
    if (line.trim().length === 0) {
      event = ""
      continue
    }
    if (line.startsWith("event:")) {
      event = line.slice(6).trim()
      continue
    }
    if (!line.startsWith("data:")) continue
    const data = parseJson(line.slice(5).trim())
    if (event === "turn.text.appended") {
      const parsed = TextDelta.safeParse(data)
      if (parsed.success) pieces.push(parsed.data.content)
    }
    if (event === "turn.tool_call.requested") {
      const parsed = ToolCall.safeParse(data)
      if (parsed.success) toolCalls.push({ name: parsed.data.name, arguments: parsed.data.arguments })
    }
    if (event === "turn.failed") {
      const parsed = Failure.safeParse(data)
      if (parsed.success) errorCode = parsed.data.code
    }
  }
  return { reply: pieces.join(""), toolCalls, errorCode }
}

const SIGNED_OUT_STATUSES: readonly number[] = [401, 403]

type SessionCreated = { readonly id: string } | { readonly refused: WebuiResult }

export function sessionOutcome(
  status: number,
  body: unknown,
  errorCode: string | null,
  headers: HeaderCheck.Seen,
): SessionCreated {
  const wrapped = SessionWrapped.safeParse(body)
  const bare = SessionBare.safeParse(body)
  const id = wrapped.success ? wrapped.data.data.id : bare.success ? bare.data.id : null
  if (status >= 200 && status < 300 && id !== null) return { id }
  if (SIGNED_OUT_STATUSES.includes(status)) {
    const error = ErrorBody.safeParse(body)
    const code = errorCode ?? (error.success ? (error.data.error.code ?? null) : null)
    return { refused: { status, reply: "", toolCalls: [], errorCode: code, headers } }
  }
  throw new Error(`the gateway refused to create a WebUI session (${status} ${errorCode ?? ""})`)
}

async function createSession(caller: WebuiCaller, turn: WebuiTurn): Promise<SessionCreated> {
  const url = `${caller.gatewayUrl}/api/v1/sessions`
  const response = await fetch(url, {
    method: "POST",
    headers: webuiRequestHeaders(caller, "POST", url),
    body: JSON.stringify({ modelId: turn.modelId, providerId: turn.providerId }),
    signal: AbortSignal.timeout(30_000),
  })
  return sessionOutcome(
    response.status,
    parseJson(await response.text()),
    response.headers.get(ERROR_CODE_HEADER),
    HeaderCheck.collect(response.headers),
  )
}

function decisionSender(caller: WebuiCaller, sessionId: string) {
  return async (approvalId: string, decision: string): Promise<string | null> => {
    const url = `${caller.gatewayUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/decision`
    const response = await fetch(url, {
      method: "POST",
      headers: webuiRequestHeaders(caller, "POST", url),
      body: JSON.stringify({ decision }),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await response.text()
    if (response.status === 204) return null
    const error = ErrorBody.safeParse(parseJson(text))
    return (
      response.headers.get(ERROR_CODE_HEADER) ??
      (error.success ? (error.data.error.code ?? null) : null) ??
      `status_${response.status}`
    )
  }
}

async function readStream(
  response: Response,
  caller: WebuiCaller,
  sessionId: string,
  replies: readonly ApprovalReply[],
): Promise<{ readonly text: string; readonly facts: TurnFacts }> {
  const tracker = approvalTracker(replies, decisionSender(caller, sessionId))
  const frames = frameReader()
  const decoder = new TextDecoder()
  const body = response.body
  if (body === null) return { text: "", facts: NO_TURN_FACTS }
  const reader = body.getReader()
  const pieces: string[] = []
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    const text = decoder.decode(chunk.value, { stream: true })
    pieces.push(text)
    for (const frame of frames.push(text)) await tracker.see(frame)
  }
  const tail = decoder.decode()
  pieces.push(tail)
  for (const frame of [...frames.push(tail), ...frames.flush()]) await tracker.see(frame)
  return { text: pieces.join(""), facts: tracker.facts() }
}

export async function sendWebuiTurn(caller: WebuiCaller, turn: WebuiTurn): Promise<WebuiResult> {
  const session = await createSession(caller, turn)
  if ("refused" in session) return session.refused
  const sessionId = session.id
  const url = `${caller.gatewayUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/turns`
  const client = turn.declaredClient === undefined ? WEBUI_CLIENT_HEADER : declaredClientHeader(turn.declaredClient)
  const response = await fetch(url, {
    method: "POST",
    headers: webuiRequestHeaders(caller, "POST", url, client),
    body: JSON.stringify(turnBody(turn)),
    signal: AbortSignal.timeout(120_000),
  })
  const header = response.headers.get(ERROR_CODE_HEADER)
  const seen = HeaderCheck.collect(response.headers)
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const streamed = await readStream(response, caller, sessionId, turn.approvalReplies ?? [])
    const parsed = parseTurnStream(streamed.text)
    return {
      status: response.status,
      ...parsed,
      errorCode: header ?? parsed.errorCode,
      headers: seen,
      facts: streamed.facts,
    }
  }
  const text = await response.text()
  const error = ErrorBody.safeParse(parseJson(text))
  const code = header ?? (error.success ? (error.data.error.code ?? null) : null)
  return {
    status: response.status,
    reply: "",
    toolCalls: [],
    errorCode: code ?? (response.ok ? NOT_A_STREAM : null),
    headers: seen,
  }
}
