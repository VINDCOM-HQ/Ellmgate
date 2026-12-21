import type { Page, Route } from "@playwright/test"
import type {
  ApprovalRequest,
  EventFrame,
  HarnessLesson,
  TriggerResult,
  ImprovementProgressEvent,
  SubAgentRun,
} from "@ellmgate-ai/sdk"
import type { EngineClient } from "./engine"
import { E2E_EID, newLog, type RequestLog } from "./policy-engine"

const ERROR_CODE_HEADER = "x-ellmgate-error-code"

const tokens = { inputTokens: 120, outputTokens: 40, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

export const REVIEWER_SESSION = E2E_EID("sn", 202)
export const EXPLORE_SESSION = E2E_EID("sn", 201)
export const LESSON_ID = "lsn_e2e0000000000201"
export const LOOP_ID = E2E_EID("lp", 201)

export function subAgentTree(rootId: string): SubAgentRun[] {
  return [
    {
      sessionId: EXPLORE_SESSION,
      parentId: rootId,
      agent: "explore",
      title: "Find the failing fixture",
      status: "waiting",
      createdAt: "2026-12-18T01:00:00.000Z",
      usage: { own: { costUsd: 0.04, tokens }, subtree: { costUsd: 0.07, tokens }, byPersona: [] },
    },
    {
      sessionId: REVIEWER_SESSION,
      parentId: EXPLORE_SESSION,
      agent: "code-review",
      title: "Review the fixture change",
      status: "finished",
      scope: ["tests/fixtures/**", "docs/**"],
      createdAt: "2026-12-18T01:01:00.000Z",
      usage: { own: { costUsd: 0.03, tokens }, subtree: { costUsd: 0.03, tokens }, byPersona: [] },
    },
  ]
}

export const sessionUsage = {
  own: { costUsd: 0.12, tokens },
  subtree: { costUsd: 0.19, tokens },
  byPersona: [
    { persona: "build", costUsd: 0.12, tokens },
    { persona: "explore", costUsd: 0.04, tokens },
    { persona: "code-review", costUsd: 0.03, tokens },
  ],
}

export function harnessCheckApproval(rootSessionId: string): ApprovalRequest {
  return {
    id: E2E_EID("ap", 201),
    sessionId: rootSessionId,
    harnessCheck: { script: "lint", event: "before_finish" },
    permission: "harness_check",
    patterns: ["lint"],
    metadata: { mcp: false, severity: "normal", sessionApproval: false },
    alwaysPatterns: [],
    allowForSession: false,
  }
}

export function pendingLesson(rootSessionId: string): HarnessLesson {
  return {
    id: LESSON_ID,
    workspacePath: "/workspace",
    persona: "build",
    kind: "run_targeted_tests_before_full",
    subject: "tests",
    note: "Run the targeted tests before the full suite.",
    status: "pending",
    evidence: { loopId: LOOP_ID, sessionId: rootSessionId, candidate: 1 },
    provenance: {
      persona: "build",
      harnessVersion: 1,
      providerId: "openai",
      modelId: "gpt-5-nano",
      recordedAt: "2026-12-18T01:05:00.000Z",
    },
    createdAt: "2026-12-18T01:05:00.000Z",
    expiresAt: "2027-01-17T01:05:00.000Z",
    wins: 0,
    losses: 0,
    retired: false,
  }
}

export function loopProgress(
  rootSessionId: string,
  overrides: Partial<ImprovementProgressEvent> = {},
): ImprovementProgressEvent {
  return {
    sessionId: rootSessionId,
    loopId: LOOP_ID,
    phase: "probing",
    probes: [
      { index: 0, sessionId: E2E_EID("sn", 211), status: "finished", costUsd: 0.11 },
      { index: 1, sessionId: E2E_EID("sn", 212), status: "running", costUsd: 0.06 },
    ],
    costUsd: 0.17,
    ceilingUsd: 1,
    ...overrides,
  }
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

const record = (log: RequestLog, route: Route) => {
  const request = route.request()
  const raw = request.postData()
  log.requests.push({
    method: request.method(),
    path: new URL(request.url()).pathname,
    body: raw ? JSON.parse(raw) : undefined,
  })
}

export async function serveSubAgents(page: Page, rootId: string, runs: readonly SubAgentRun[]): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/sessions/${rootId}/sub-agents`),
    (route) => json(route, 200, { data: runs }),
  )
}

type SessionBody = { data: Record<string, unknown> | Record<string, unknown>[] }

type SessionPatch = Readonly<Record<string, unknown>>

const patched = (sessionId: string, patch: SessionPatch, entry: Record<string, unknown>) =>
  entry.id === sessionId ? { ...entry, ...patch } : entry

async function patchSession(route: Route, sessionId: string, patch: SessionPatch): Promise<void> {
  const response = await route.fetch()
  const body = (await response.json()) as Partial<SessionBody>
  if (!response.ok() || !body.data) return route.fulfill({ response })
  const data = Array.isArray(body.data)
    ? body.data.map((entry) => patched(sessionId, patch, entry))
    : patched(sessionId, patch, body.data)
  return route.fulfill({ response, json: { ...body, data } })
}

async function serveSessionPatch(page: Page, sessionId: string, patch: SessionPatch): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/sessions/${sessionId}`) || url.pathname.endsWith("/api/v1/sessions"),
    (route) =>
      route.request().method() === "GET"
        ? patchSession(route, sessionId, patch).catch(() => route.fallback().catch(() => undefined))
        : route.fallback(),
  )
}

export async function serveSessionUsage(page: Page, sessionId: string): Promise<void> {
  await serveSessionPatch(page, sessionId, { usage: sessionUsage })
}

export async function serveAsSubAgent(page: Page, sessionId: string, parentId: string): Promise<void> {
  await serveSessionPatch(page, sessionId, { parentId })
}

export async function serveTriggerResults(
  page: Page,
  sessionId: string,
  results: readonly TriggerResult[],
): Promise<RequestLog> {
  const log = newLog()
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/sessions/${sessionId}/trigger-results`),
    (route) => {
      record(log, route)
      return json(route, 200, { data: results })
    },
  )
  return log
}

export type SeededPrompt = { readonly id: string; readonly createdAt: number }

export async function seededPrompts(engine: EngineClient, sessionId: string): Promise<SeededPrompt[]> {
  const messages = (await engine.listMessages({ sessionId, limit: 500 })).data?.data ?? []
  return messages
    .filter((message) => message.role === "user")
    .map((message) => ({ id: message.id, createdAt: Date.parse(message.createdAt) }))
}

export const after = (prompt: SeededPrompt, millis: number) => new Date(prompt.createdAt + millis).toISOString()

export const resultIdOf = (index: number) => E2E_EID("tr", index)

type AgentProfileBody = { data?: Record<string, unknown>[] }

async function patchAgents(route: Route): Promise<void> {
  const response = await route.fetch()
  const body = (await response.json()) as AgentProfileBody
  if (!response.ok() || !Array.isArray(body.data)) return route.fulfill({ response })
  const data = body.data.map((agent) => ({ ...agent, improvementOffered: true }))
  return route.fulfill({ response, json: { ...body, data } })
}

export async function offerImprovementLoop(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/agent-profiles"),
    (route) =>
      route.request().method() === "GET"
        ? patchAgents(route).catch(() => route.fallback().catch(() => undefined))
        : route.fallback(),
  )
}

export async function offerImprovement(page: Page, sessionId: string, answers: readonly number[]): Promise<RequestLog> {
  const log = newLog()
  const queue = [...answers]
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/sessions/${sessionId}/improvements`),
    (route) => {
      record(log, route)
      const status = queue.shift() ?? 202
      if (status === 409)
        return route.fulfill({
          status,
          contentType: "application/json",
          headers: { [ERROR_CODE_HEADER]: "improvement_unavailable" },
          body: JSON.stringify({
            error: {
              code: "improvement_unavailable",
              message: "The improvement loop is not available for this session",
              status,
            },
          }),
        })
      return json(route, 202, { data: { sessionId, messageId: E2E_EID("mg", 201) } })
    },
  )
  return log
}

export async function answerLessons(page: Page): Promise<RequestLog> {
  const log = newLog()
  await page.route(/\/api\/v1\/lessons\/[^/]+\/(confirmation|dismissal)$/, (route) => {
    record(log, route)
    const keep = route.request().url().endsWith("/confirmation")
    return keep ? json(route, 200, { data: { ...pendingLesson("sn"), status: "kept" } }) : route.fulfill({ status: 204 })
  })
  return log
}

const sseBody = (frames: readonly EventFrame[]) =>
  frames.map((frame) => `event: ${frame.event}\ndata: ${JSON.stringify(frame)}\n\n`).join("")

export type ScriptedEvents = { readonly push: (frames: readonly EventFrame[]) => void }

export async function scriptEvents(page: Page): Promise<ScriptedEvents> {
  const queued: EventFrame[][] = []
  const waiting: Route[] = []
  const flush = () => {
    while (queued.length > 0 && waiting.length > 0) {
      const route = waiting.shift()
      const frames = queued.shift()
      if (route && frames)
        void route
          .fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(frames) })
          .catch(() => undefined)
    }
  }
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/events/all"),
    (route) => {
      waiting.push(route)
      flush()
    },
  )
  return {
    push: (frames) => {
      queued.push([...frames])
      flush()
    },
  }
}

export function frameOf<Name extends EventFrame["event"]>(
  event: Name,
  workspace: string,
  data: Extract<EventFrame, { event: Name }>["data"],
): EventFrame {
  return { event, workspace, data } as EventFrame
}

export type Notified = { title: string; description?: string; href?: string }

declare global {
  interface Window {
    e2eNotifications?: Notified[]
  }
}

export async function recordNotifications(page: Page, focused: boolean): Promise<() => Promise<Notified[]>> {
  await page.addInitScript((hasFocus: boolean) => {
    const calls: Notified[] = []
    Object.assign(window, {
      e2eNotifications: calls,
      ellmgateSettingsTest: {
        notify: async (title: string, description?: string, href?: string) => {
          calls.push({ title, description, href })
        },
      },
    })
    Document.prototype.hasFocus = () => hasFocus
  }, focused)
  return () => page.evaluate(() => window.e2eNotifications ?? [])
}
