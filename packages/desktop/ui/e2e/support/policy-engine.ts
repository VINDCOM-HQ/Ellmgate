import type { Page, Request, Route } from "@playwright/test"
import type {
  AgentSession,
  ApprovalRequest,
  BackgroundProcess,
  EffectiveSettings,
  ExecutionStatus,
  MessageBlock,
  PolicyHold,
  SessionMessage,
} from "@ellmgate-ai/sdk"
import type { EngineClient } from "./engine"

const ERROR_CODE_HEADER = "x-ellmgate-error-code"

export type Recorded = { readonly method: string; readonly path: string; readonly body: unknown }

export type RequestLog = { readonly requests: Recorded[] }

const sessionPath = (sessionId: string, rest = "") => `/api/v1/sessions/${sessionId}${rest}`

const pathOf = (request: Request) => new URL(request.url()).pathname

function bodyOf(request: Request): unknown {
  const raw = request.postData()
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function record(log: RequestLog, request: Request) {
  log.requests.push({ method: request.method(), path: pathOf(request), body: bodyOf(request) })
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

const refuse = (route: Route, status: number, code: string, message: string) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { [ERROR_CODE_HEADER]: code },
    body: JSON.stringify({ error: { code, message, status } }),
  })

const noContent = (route: Route) => route.fulfill({ status: 204, body: "" })

export const newLog = (): RequestLog => ({ requests: [] })

export const sent = (log: RequestLog, method: string, suffix: string) =>
  log.requests.filter((entry) => entry.method === method && entry.path.endsWith(suffix))

export const E2E_EID = (prefix: string, serial: number) =>
  `${prefix}_01jcz8k3m5n6p7q8r9s0e2e${String(serial).padStart(3, "0")}`

export function sessionApproval(sessionId: string, allowForSession: boolean): ApprovalRequest {
  return {
    id: E2E_EID("ap", 1),
    sessionId,
    permission: "bash",
    patterns: ["git push"],
    metadata: { mcp: false, severity: "normal", sessionApproval: allowForSession },
    alwaysPatterns: allowForSession ? ["git push"] : [],
    allowForSession,
  }
}

export async function offerApproval(
  page: Page,
  approval: ApprovalRequest,
  options: { refuseSessionApproval: boolean },
): Promise<RequestLog> {
  const log = newLog()
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/approvals"),
    (route) => (route.request().method() === "GET" ? json(route, 200, { data: [approval] }) : route.fallback()),
  )
  await page.route(`**/api/v1/approvals/${approval.id}/decision`, (route) => {
    const request = route.request()
    record(log, request)
    const body = bodyOf(request)
    const always = typeof body === "object" && body !== null && "decision" in body && body.decision === "allow_always"
    if (always && options.refuseSessionApproval)
      return refuse(route, 409, "allow_always_not_permitted", "Your administrator requires approval every time")
    return noContent(route)
  })
  return log
}

export function policyStoppedTurn(
  sessionId: string,
  refusalClass: PolicyHold["class"] = "file_delete",
): SessionMessage[] {
  const promptId = E2E_EID("mg", 1)
  const replyId = E2E_EID("mg", 2)
  const promptBlock: MessageBlock = {
    id: E2E_EID("bk", 1),
    sessionId,
    messageId: promptId,
    order: 1,
    type: "text",
    text: "Clean the build folder",
  }
  const refused: MessageBlock = {
    id: E2E_EID("bk", 2),
    sessionId,
    messageId: replyId,
    order: 2,
    type: "tool_call",
    callId: "tc_e2e_policy",
    toolName: "bash",
    executor: "engine",
    progress: {
      status: "failed",
      input: { command: "rm -rf build" },
      errorMessage: "Blocked by your organisation's policy.",
      failure: "permission_denied",
      refusalSource: "organisation",
      refusalClass,
      policyDetail: "Your organisation's policy does not allow deleting files.",
      startedAt: "2026-12-09T02:06:41.000Z",
      endedAt: "2026-12-09T02:06:41.010Z",
    },
  }
  return [
    {
      id: promptId,
      sessionId,
      role: "user",
      order: 1,
      createdAt: "2026-12-09T02:06:40.000Z",
      agent: "build",
      model: { providerId: "", modelId: "" },
      blocks: [promptBlock],
    },
    {
      id: replyId,
      sessionId,
      role: "assistant",
      order: 2,
      createdAt: "2026-12-09T02:06:41.000Z",
      completedAt: "2026-12-09T02:06:42.000Z",
      parentId: promptId,
      providerId: "openai",
      modelId: "gpt-5-nano",
      mode: "build",
      agent: "build",
      workingDirectory: { cwd: "/", root: "/" },
      cost: 0,
      usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      finishReason: "policy_blocked",
      blocks: [refused],
    },
  ]
}

export async function serveTranscript(page: Page, sessionId: string, messages: readonly SessionMessage[]) {
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(sessionId, "/messages")),
    (route) =>
      route.request().method() === "GET" ? json(route, 200, { data: messages, nextCursor: null }) : route.fallback(),
  )
}

export function sessionLimitHold(): PolicyHold {
  return {
    class: "file_delete",
    heldAt: "2026-12-09T02:07:40.000Z",
    reason: "session_limit",
    acknowledgementRequired: true,
  }
}

export async function holdTurns(page: Page, session: AgentSession): Promise<RequestLog> {
  const log = newLog()
  const state = { held: true }
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(session.id)),
    (route) =>
      route.request().method() === "GET"
        ? json(route, 200, { data: { ...session, policyHold: state.held ? sessionLimitHold() : undefined } })
        : route.fallback(),
  )
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(session.id, "/policy-hold/acknowledgement")),
    (route) => {
      record(log, route.request())
      state.held = false
      return noContent(route)
    },
  )
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(session.id, "/turns")),
    (route) => {
      const request = route.request()
      if (request.method() !== "POST") return route.fallback()
      record(log, request)
      if (state.held)
        return refuse(
          route,
          409,
          "policy_hold",
          "Your organisation's policy blocked this session repeatedly. Review what was blocked and acknowledge it before you continue.",
        )
      const body = bodyOf(request)
      const messageId =
        typeof body === "object" && body !== null && "messageId" in body && typeof body.messageId === "string"
          ? body.messageId
          : E2E_EID("mg", 9)
      return json(route, 202, { data: { sessionId: session.id, messageId } })
    },
  )
  return log
}

export async function acceptTurns(page: Page, sessionId: string): Promise<RequestLog> {
  const log = newLog()
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(sessionId, "/turns")),
    (route) => {
      const request = route.request()
      if (request.method() !== "POST") return route.fallback()
      record(log, request)
      return json(route, 202, { data: { sessionId, messageId: E2E_EID("mg", 9) } })
    },
  )
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(sessionId, "/policy-hold/acknowledgement")),
    (route) => {
      record(log, route.request())
      return noContent(route)
    },
  )
  return log
}

export const elevatedStatus = (effective: ExecutionStatus["effective"]): ExecutionStatus => ({
  elevated: true,
  kinds: ["administrators", "full_token", "high_integrity"],
  effective,
})

export async function reportExecution(page: Page, engine: EngineClient, execution: ExecutionStatus): Promise<void> {
  const settings: EffectiveSettings | undefined = (await engine.getEffectiveSettings()).data?.data
  if (!settings) throw new Error("the engine did not return its effective settings")
  const body = { data: { ...settings, execution } }
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/settings/effective"),
    (route) => (route.request().method() === "GET" ? json(route, 200, body) : route.fallback()),
  )
}

export async function refuseTurnsForUpdate(page: Page, sessionId: string): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(sessionId, "/turns")),
    (route) =>
      route.request().method() === "POST"
        ? refuse(route, 409, "engine_update_required", "Update Ellmgate on this device")
        : route.fallback(),
  )
}

export async function serveBackgroundProcesses(page: Page, sessionId: string): Promise<RequestLog> {
  const log = newLog()
  const running: BackgroundProcess[] = [
    {
      id: "bp_3f9a1c2d4e5b6a70",
      sessionId,
      pid: 41872,
      description: "Start the dev server",
      startedAt: "2026-12-09T02:06:41.000Z",
    },
  ]
  const state = { running }
  await page.route(
    (url) => url.pathname.endsWith(sessionPath(sessionId, "/background-processes")),
    (route) => (route.request().method() === "GET" ? json(route, 200, { data: state.running }) : route.fallback()),
  )
  await page.route(
    (url) => url.pathname.includes(sessionPath(sessionId, "/background-processes/")),
    (route) => {
      const request = route.request()
      if (request.method() !== "DELETE") return route.fallback()
      record(log, request)
      const processId = pathOf(request).split("/").at(-1)
      state.running = state.running.filter((process) => process.id !== processId)
      return noContent(route)
    },
  )
  return log
}
