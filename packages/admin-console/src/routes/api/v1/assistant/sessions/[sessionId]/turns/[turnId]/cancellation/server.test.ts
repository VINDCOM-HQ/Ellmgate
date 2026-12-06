import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  CALLER,
  FOREIGN_SESSION,
  OWN_SESSION,
  PERSONA,
  TENANT,
  TURN,
  assistantAccess,
  installAssistantAccessMocks,
  jsonRequest,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

type Outcome = { kind: "not_found" } | { kind: "accepted"; turnId: string; orphaned: boolean }

const state = {
  outcome: { kind: "accepted", turnId: TURN, orphaned: false } as Outcome,
  cancellations: [] as Array<{ scope: { tenantId: string; userId: string; sessionId: string }; turnId: string }>,
  emitted: [] as Array<{ audience: { tenantId: string; userId: string }; event: AssistantApi.Event }>,
}

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantPersonaName: async () => PERSONA,
}))
mock.module("#lib/server/assistant-turns.ts", () => ({
  cancelAssistantTurn: async (scope: { tenantId: string; userId: string; sessionId: string }, turnId: string) => {
    state.cancellations.push({ scope, turnId })
    return state.outcome
  },
}))
mock.module("#lib/server/assistant-events.ts", () => ({
  emitAssistantEvent: (audience: { tenantId: string; userId: string }, event: AssistantApi.Event) => {
    state.emitted.push({ audience, event })
  },
}))

const routeModule = await import("./+server")
const { POST } = routeModule

function cancellationPath(sessionId: string, turnId: string): string {
  return `/api/v1/assistant/sessions/${sessionId}/turns/${turnId}/cancellation`
}

function cancel(sessionId: string, turnId: string = TURN, body: unknown = {}) {
  const request = jsonRequest(cancellationPath(sessionId, turnId), { method: "POST", body })
  return POST({ request, params: { sessionId, turnId } } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  state.outcome = { kind: "accepted", turnId: TURN, orphaned: false }
  state.cancellations.length = 0
  state.emitted.length = 0
})

describe("POST /api/v1/assistant/sessions/[sessionId]/turns/[turnId]/cancellation", () => {
  it("exports only POST and is CSRF-guarded", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["POST"])
    expect(requiresCsrfCheck(cancellationPath(OWN_SESSION, TURN), "POST")).toBe(true)
  })

  it("refuses unauthenticated callers with 401", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await cancel(OWN_SESSION)).status).toBe(401)
    expect(state.cancellations).toEqual([])
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await cancel(OWN_SESSION)).status).toBe(403)
    expect(state.cancellations).toEqual([])
  })

  it("answers 404 for another user's session and cancels nothing", async () => {
    expect((await cancel(FOREIGN_SESSION)).status).toBe(404)
    expect(state.cancellations).toEqual([])
  })

  it("rejects malformed ids and a non-empty body with 400", async () => {
    expect((await cancel("nope")).status).toBe(400)
    expect((await cancel(OWN_SESSION, "not-a-turn")).status).toBe(400)
    expect((await cancel(OWN_SESSION, TURN, { reason: "x" })).status).toBe(400)
    expect(state.cancellations).toEqual([])
  })

  it("answers 202 and asks the owning replica to cancel the caller's turn", async () => {
    const response = await cancel(OWN_SESSION)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { sessionId: OWN_SESSION, turnId: TURN } })
    expect(state.cancellations).toEqual([
      { scope: { tenantId: TENANT, userId: CALLER, sessionId: OWN_SESSION }, turnId: TURN },
    ])
    expect(state.emitted).toEqual([])
  })

  it("announces the cancellation itself when no replica owns the turn any more", async () => {
    state.outcome = { kind: "accepted", turnId: TURN, orphaned: true }
    expect((await cancel(OWN_SESSION)).status).toBe(202)
    expect(state.emitted).toEqual([
      {
        audience: { tenantId: TENANT, userId: CALLER },
        event: { type: "session.turn.cancelled", sessionId: OWN_SESSION, turnId: TURN },
      },
    ])
  })

  it("answers 404 turn_not_found when that turn is not running", async () => {
    state.outcome = { kind: "not_found" }
    const response = await cancel(OWN_SESSION)
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("turn_not_found")
  })
})
