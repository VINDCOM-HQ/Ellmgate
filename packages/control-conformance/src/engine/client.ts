import { bodyErrorCode } from "../stack/console-client"
import { CLIENT_HEADER, clientHeaderValue, workspaceHeaderValue } from "@ellmgate-ai/sdk/handshake"
import { REQUEST_ID_HEADER, uuidV7 } from "@ellmgate-ai/sdk/request-id"
import { z } from "zod"
import type { ToolOutcome } from "../runner/outcome"

const ENGINE_USER = "ellmgate"
const CLIENT = clientHeaderValue({ type: "tui", version: "0.1.0+conformance" })
const TURN_TIMEOUT_MS = 120_000

export const ENGINE_TIMEOUT_CODE = "conformance_engine_timeout"

export type SignInRefusal = { readonly status: number; readonly errorCode: string | null }

export type EngineCaller = {
  readonly url: string
  readonly password: string
  readonly workspace: string
  readonly signInRefusal?: SignInRefusal
}

export class EngineSignInRefused extends Error {
  constructor(readonly refusal: SignInRefusal) {
    super(`the engine refused sign-in (${refusal.status}${refusal.errorCode === null ? "" : ` ${refusal.errorCode}`})`)
  }
}

const SIGN_IN_REFUSALS: readonly number[] = [401, 403]

export type ApprovalReply = "deny" | "once" | "always"

export type ApprovalOffer = { readonly sessionApproval: boolean; readonly alwaysPatterns: readonly string[] }

export type EngineTurn = {
  readonly text: string
  readonly model: { readonly providerId: string; readonly modelId: string } | null
  readonly agent: string | null
  readonly variant?: string | null
  readonly approvalReplies?: readonly ApprovalReply[]
  readonly afterFirstApproval?: AfterApproval
}

export type AfterApproval = () => Promise<readonly string[]>

const NOTHING_AFTER_APPROVAL: AfterApproval = async () => []

export type EngineTurnResult = {
  readonly status: number
  readonly errorCode: string | null
  readonly reply: string
  readonly tools: readonly ToolOutcome[]
  readonly approvals: number
  readonly approvalOffers: readonly ApprovalOffer[]
  readonly approvalRefusals: readonly string[]
  readonly secretBlocked: boolean
  readonly secretFindings: readonly string[] | null
  readonly problems: readonly string[]
}

const Envelope = z.object({ data: z.unknown() })
const SessionData = z.object({ id: z.string().min(1) }).passthrough()
const Frame = z.object({ event: z.string(), data: z.unknown() }).passthrough()
const BlockChanged = z.object({
  block: z
    .object({
      id: z.string(),
      sessionId: z.string().optional(),
      messageId: z.string().optional(),
      type: z.string(),
      text: z.string().optional(),
      toolName: z.string().optional(),
      callId: z.string().optional(),
      progress: z.object({ status: z.string(), failure: z.string().optional() }).passthrough().optional(),
    })
    .passthrough(),
})
const MessageChanged = z.object({
  message: z.object({ id: z.string(), sessionId: z.string().optional(), role: z.string() }).passthrough(),
})
const ApprovalRequested = z.object({
  approval: z
    .object({
      id: z.string(),
      sessionId: z.string(),
      alwaysPatterns: z.array(z.string()).default([]),
      metadata: z
        .object({ sessionApproval: z.boolean().default(false) })
        .passthrough()
        .default({ sessionApproval: false }),
    })
    .passthrough(),
})
const TurnEnded = z.object({
  sessionId: z.string().optional(),
  error: z.object({ code: z.string() }).passthrough().optional(),
})
const SecretDetected = z
  .object({
    sessionId: z.string(),
    blocked: z.boolean().optional(),
    findings: z.array(z.object({ kind: z.string() }).passthrough()).default([]),
  })
  .passthrough()
const PendingPrompt = z.object({ id: z.string(), sessionId: z.string() }).passthrough()
const UnreadApproval = z.object({ approval: PendingPrompt })
const QuestionRequested = z.object({ question: PendingPrompt })
const SessionOpened = z.object({
  session: z.object({ id: z.string().min(1), parentId: z.string().nullable().optional() }).passthrough(),
})

function headers(caller: EngineCaller, withBody: boolean): Headers {
  return new Headers({
    authorization: `Basic ${Buffer.from(`${ENGINE_USER}:${caller.password}`).toString("base64")}`,
    accept: "application/json, text/event-stream",
    [CLIENT_HEADER]: CLIENT,
    [REQUEST_ID_HEADER]: uuidV7(),
    "x-ellmgate-workspace": workspaceHeaderValue(caller.workspace),
    ...(withBody ? { "content-type": "application/json" } : {}),
  })
}

export async function engineCall(
  caller: EngineCaller,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${caller.url}${path}`, {
    method,
    headers: headers(caller, body !== undefined),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  const text = await response.text()
  try {
    return { status: response.status, body: text.length === 0 ? null : JSON.parse(text) }
  } catch {
    return { status: response.status, body: text }
  }
}

function expectOk(result: { status: number; body: unknown }, what: string): void {
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`the engine refused ${what} (${result.status}): ${JSON.stringify(result.body).slice(0, 300)}`)
  }
}

export const CONSOLE_UNAVAILABLE_CODE = "console_unavailable"

export function configRoutesDownRefresh(result: { readonly status: number; readonly body: unknown }): boolean {
  return result.status === 503 && bodyErrorCode(result.body) === CONSOLE_UNAVAILABLE_CODE
}

export async function signInEngine(
  caller: EngineCaller,
  bearer: string,
  options: { readonly interactive?: boolean; readonly configRoutesDown?: boolean } = {},
): Promise<void> {
  const body = options.interactive === true ? { bearer, interactive: true } : { bearer }
  const signedIn = await engineCall(caller, "PUT", "/api/v1/sign-in", body)
  if (SIGN_IN_REFUSALS.includes(signedIn.status))
    throw new EngineSignInRefused({ status: signedIn.status, errorCode: bodyErrorCode(signedIn.body) })
  expectOk(signedIn, "sign-in")
  const refreshed = await engineCall(caller, "POST", "/api/v1/provisioning/refreshes")
  if (options.configRoutesDown === true && configRoutesDownRefresh(refreshed)) return
  expectOk(refreshed, "the provisioning refresh")
}

export async function refreshEngine(caller: EngineCaller): Promise<void> {
  expectOk(await engineCall(caller, "POST", "/api/v1/provisioning/refreshes"), "the provisioning refresh")
}

export type RefreshRefusal = { readonly status: number; readonly errorCode: string | null }

const SIGNED_OUT_STATUSES: readonly number[] = [401, 403]

export function refreshRefusal(result: { readonly status: number; readonly body: unknown }): RefreshRefusal | null {
  if (result.status >= 200 && result.status < 300) return null
  if (!SIGNED_OUT_STATUSES.includes(result.status)) expectOk(result, "the provisioning refresh")
  return { status: result.status, errorCode: bodyErrorCode(result.body) }
}

export async function refreshBeforeTurn(caller: EngineCaller): Promise<RefreshRefusal | null> {
  return refreshRefusal(await engineCall(caller, "POST", "/api/v1/provisioning/refreshes"))
}

export type CollectedText = { readonly messageId: string | null; readonly text: string }

export type Collected = {
  text: Map<string, CollectedText>
  roles: Map<string, string>
  tools: Map<string, ToolOutcome>
  approvals: number
  questions: number
  readonly replies: readonly ApprovalReply[]
  readonly afterFirstApproval: AfterApproval
  offers: ApprovalOffer[]
  refusals: string[]
  secretBlocked: boolean
  secretFindings: string[] | null
  errorCode: string | null
  problems: string[]
  unanswered: string[]
  family: Set<string>
  done: boolean
}

const GRACE_AFTER_REFUSAL_MS = 3_000

export function emptyCollected(
  replies: readonly ApprovalReply[] = [],
  afterFirstApproval: AfterApproval = NOTHING_AFTER_APPROVAL,
): Collected {
  return {
    text: new Map(),
    roles: new Map(),
    tools: new Map(),
    approvals: 0,
    questions: 0,
    replies,
    afterFirstApproval,
    offers: [],
    refusals: [],
    secretBlocked: false,
    secretFindings: null,
    errorCode: null,
    problems: [],
    unanswered: [],
    family: new Set(),
    done: false,
  }
}

export function openWork(collected: Pick<Collected, "tools" | "unanswered">): string[] {
  const tools = [...collected.tools.entries()]
    .filter(([, tool]) => !tool.succeeded && tool.failure === null)
    .map(([callId, tool]) => `the tool call ${tool.name} (${callId}) never finished`)
  return [...tools, ...collected.unanswered]
}

const DECISIONS: Readonly<Record<Exclude<ApprovalReply, "deny">, string>> = {
  once: "allow_once",
  always: "allow_always",
}

function decisionPath(approvalId: string): string {
  return `/api/v1/approvals/${encodeURIComponent(approvalId)}/decision`
}

async function deny(caller: EngineCaller, approvalId: string, collected: Collected): Promise<void> {
  const result = await engineCall(caller, "POST", decisionPath(approvalId), { decision: "deny", automated: true })
  if (result.status < 200 || result.status >= 300) {
    collected.problems.push(`the engine refused the automated approval decision (${result.status})`)
  }
}

async function decide(caller: EngineCaller, approvalId: string, reply: ApprovalReply, collected: Collected) {
  if (reply === "deny") return deny(caller, approvalId, collected)
  const result = await engineCall(caller, "POST", decisionPath(approvalId), { decision: DECISIONS[reply] })
  if (result.status >= 200 && result.status < 300) return
  collected.refusals.push(bodyErrorCode(result.body) ?? `http_${result.status}`)
  await deny(caller, approvalId, collected)
}

async function dismiss(caller: EngineCaller, questionId: string, collected: Collected): Promise<void> {
  collected.questions += 1
  const result = await engineCall(caller, "POST", `/api/v1/questions/${encodeURIComponent(questionId)}/dismissal`)
  if (result.status >= 200 && result.status < 300) return
  collected.unanswered.push(`the engine asked the question ${questionId} and refused its dismissal (${result.status})`)
}

export async function absorb(
  caller: EngineCaller,
  sessionId: string,
  frame: z.infer<typeof Frame>,
  collected: Collected,
): Promise<void> {
  if (frame.event === "stream.resync_required") {
    collected.problems.push("the engine event stream asked for a resync, so frames may be missing")
  }
  collected.family.add(sessionId)
  if (frame.event === "session.opened" || frame.event === "session.changed") {
    const parsed = SessionOpened.safeParse(frame.data)
    const parent = parsed.success ? parsed.data.session.parentId : null
    if (parsed.success && typeof parent === "string" && collected.family.has(parent))
      collected.family.add(parsed.data.session.id)
  }
  if (frame.event === "message.changed") {
    const parsed = MessageChanged.safeParse(frame.data)
    if (parsed.success && parsed.data.message.sessionId === sessionId)
      collected.roles.set(parsed.data.message.id, parsed.data.message.role)
  }
  if (frame.event === "message.block.changed") {
    const parsed = BlockChanged.safeParse(frame.data)
    const owner = parsed.success ? parsed.data.block.sessionId : undefined
    if (!parsed.success || owner === undefined || !collected.family.has(owner)) return
    const block = parsed.data.block
    if (block.type === "text" && block.text !== undefined && owner === sessionId)
      collected.text.set(block.id, { messageId: block.messageId ?? null, text: block.text })
    if (block.type === "tool_call" && block.toolName !== undefined) {
      const status = block.progress?.status ?? "queued"
      collected.tools.set(block.callId ?? block.id, {
        name: block.toolName,
        succeeded: status === "succeeded",
        failure: status === "failed" ? (block.progress?.failure ?? "error") : null,
      })
    }
  }
  if (frame.event === "question.requested") {
    const asked = QuestionRequested.safeParse(frame.data)
    if (asked.success && collected.family.has(asked.data.question.sessionId))
      await dismiss(caller, asked.data.question.id, collected)
  }
  if (frame.event === "approval.requested") {
    const parsed = ApprovalRequested.safeParse(frame.data)
    if (!parsed.success) {
      const unread = UnreadApproval.safeParse(frame.data)
      if (unread.success && collected.family.has(unread.data.approval.sessionId))
        collected.unanswered.push(`the approval ${unread.data.approval.id} could not be read, so it was never answered`)
      return
    }
    if (!collected.family.has(parsed.data.approval.sessionId)) return
    const reply = collected.replies[collected.approvals] ?? "deny"
    collected.approvals += 1
    collected.offers.push({
      sessionApproval: parsed.data.approval.metadata.sessionApproval,
      alwaysPatterns: parsed.data.approval.alwaysPatterns,
    })
    await decide(caller, parsed.data.approval.id, reply, collected)
    if (collected.approvals === 1) collected.problems.push(...(await collected.afterFirstApproval()))
  }
  if (frame.event === "session.secret.detected") {
    const parsed = SecretDetected.safeParse(frame.data)
    if (!parsed.success || !collected.family.has(parsed.data.sessionId)) return
    if (parsed.data.blocked === true) collected.secretBlocked = true
    collected.secretFindings = [
      ...(collected.secretFindings ?? []),
      ...parsed.data.findings.map((finding) => finding.kind),
    ]
  }
  if (frame.event === "session.turn.finished" || frame.event === "session.turn.failed") {
    const parsed = TurnEnded.safeParse(frame.data)
    if (!parsed.success || parsed.data.sessionId !== sessionId) return
    collected.errorCode = parsed.data.error?.code ?? null
    collected.done = true
  }
}

function frameData(raw: string): unknown {
  const data = raw
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("")
  if (data.length === 0) return null
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

async function readEvents(
  caller: EngineCaller,
  stream: ReadableStream<Uint8Array>,
  sessionId: () => string | null,
  collected: Collected,
): Promise<void> {
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  let buffer = ""
  while (!collected.done) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split("\n\n")
    buffer = frames.pop() ?? ""
    for (const raw of frames) {
      const id = sessionId()
      const frame = Frame.safeParse(frameData(raw))
      if (id === null || !frame.success) continue
      try {
        await absorb(caller, id, frame.data, collected)
      } catch (error) {
        collected.problems.push(
          `handling an engine event failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  await reader.cancel()
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
}

export function replyOf(collected: Pick<Collected, "text" | "roles">): string {
  return [...collected.text.values()]
    .filter((entry) => entry.messageId !== null && collected.roles.get(entry.messageId) === "assistant")
    .map((entry) => entry.text)
    .join("\n")
}

function resultOf(status: number, errorCode: string | null, collected: Collected): EngineTurnResult {
  return {
    status,
    errorCode,
    reply: replyOf(collected),
    tools: [...collected.tools.values()],
    approvals: collected.approvals,
    approvalOffers: [...collected.offers],
    approvalRefusals: [...collected.refusals],
    secretBlocked: collected.secretBlocked,
    secretFindings: collected.secretFindings === null ? null : [...collected.secretFindings],
    problems: [...collected.problems],
  }
}

const ErrorEnvelope = z.object({ error: z.object({ code: z.string() }).passthrough() }).passthrough()

const REFUSED_STREAM: readonly number[] = [401, 403]

async function refusedStream(events: Response, collected: Collected): Promise<EngineTurnResult> {
  const text = await events.text()
  const parsed = ErrorEnvelope.safeParse(parseJson(text))
  return resultOf(events.status, parsed.success ? parsed.data.error.code : `http_${events.status}`, collected)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function runEngineTurn(caller: EngineCaller, turn: EngineTurn): Promise<EngineTurnResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TURN_TIMEOUT_MS)
  const collected = emptyCollected(turn.approvalReplies ?? [], turn.afterFirstApproval)
  try {
    const events = await fetch(`${caller.url}/api/v1/events`, {
      headers: headers(caller, false),
      signal: controller.signal,
    })
    if (REFUSED_STREAM.includes(events.status)) return await refusedStream(events, collected)
    if (!events.ok || events.body === null) {
      await events.body?.cancel()
      throw new Error(`the engine event stream answered ${events.status}`)
    }
    let sessionId: string | null = null
    const reading = readEvents(caller, events.body, () => sessionId, collected).catch(() => undefined)
    const created = await engineCall(caller, "POST", "/api/v1/sessions", {})
    expectOk(created, "the new session")
    const session = SessionData.parse(Envelope.parse(created.body).data)
    sessionId = session.id
    const started = await engineCall(caller, "POST", `/api/v1/sessions/${encodeURIComponent(session.id)}/turns`, {
      blocks: [{ type: "text", text: turn.text }],
      ...(turn.model === null ? {} : { model: turn.model }),
      ...(turn.agent === null ? {} : { agent: turn.agent }),
      ...(turn.variant === undefined || turn.variant === null ? {} : { variant: turn.variant }),
    })
    if (started.status >= 300) {
      await waitFor(() => collected.secretBlocked, GRACE_AFTER_REFUSAL_MS)
      const code = ErrorEnvelope.safeParse(started.body)
      return resultOf(started.status, code.success ? code.data.error.code : `http_${started.status}`, collected)
    }
    await reading
    if (!collected.done) collected.problems.push(...openWork(collected))
    return resultOf(started.status, collected.done ? collected.errorCode : ENGINE_TIMEOUT_CODE, collected)
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

const ENGINE_STEP_PATH = /^\/api\/v1\/[a-z0-9/_-]+(\?[a-zA-Z0-9_=&%.-]+)?$/

const ENGINE_STEP_METHODS: readonly string[] = ["GET", "POST", "PUT", "PATCH", "DELETE"]

export async function callEngineStep(
  caller: EngineCaller,
  call: { readonly method: string; readonly path: string; readonly body: unknown },
): Promise<{ status: number; body: unknown }> {
  if (!ENGINE_STEP_PATH.test(call.path)) throw new Error(`refusing to call the engine path ${call.path}`)
  if (!ENGINE_STEP_METHODS.includes(call.method)) throw new Error(`refusing the engine method ${call.method}`)
  return engineCall(caller, call.method, call.path, call.body)
}
