import { beforeEach, describe, expect, it, mock } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { createFakePubSubRedis } from "#lib/server/fake-pubsub-redis.test-support.ts"
import {
  CALLER,
  FOREIGN_SESSION,
  OWN_SESSION,
  PERSONA,
  TENANT,
  TURN,
  assistantAccess,
  eventually,
  installAssistantAccessMocks,
  jsonRequest,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

const redis = createFakePubSubRedis()
const LAST_USER_MESSAGE = "77770000-0000-4000-8000-000000000007"

const state = {
  busy: false,
  compactionFails: false,
  claims: [] as Array<{ tenantId: string; userId: string; sessionId: string }>,
  released: 0,
  compactions: [] as Array<{ sessionId: string; turnId: string; parentUserMessageId: string; auto: boolean }>,
  emitted: [] as Array<{ audience: { tenantId: string; userId: string }; event: AssistantApi.Event }>,
}

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => redis.command,
  getSubscriberClient: async () => redis.subscriber,
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            { providerId: "openai", modelId: "gpt-test", providerConfig: { apiKey: "k" }, providerConfigEnc: null },
          ],
        }),
      }),
    }),
  }),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))
mock.module("#lib/server/secret-fields.ts", () => ({ readTenantField: async () => ({ apiKey: "k" }) }))
mock.module("#lib/server/assistant-persona.ts", () => ({
  assertConsoleAssistantReady: (resolution: unknown) => resolution,
  getConsoleAssistantPersonaName: async () => PERSONA,
  resolveConsoleAssistant: async () => ({
    ready: true,
    personaName: PERSONA,
    providerId: "openai",
    modelId: "gpt-test",
  }),
  resolveMatchedRoleIds: async () => [],
}))
mock.module("#lib/server/assistant-models.ts", () => ({
  listConsoleAssistantModels: async () => ({ models: [] }),
}))
mock.module("#lib/server/assistant-compaction-model.ts", () => ({
  modelLimits: async () => ({ context: 128_000, output: 8_192 }),
}))
mock.module("#lib/server/assistant-compaction-run.ts", () => ({
  loadAssistantSessionHistory: async () => [{ id: LAST_USER_MESSAGE, role: "user" }],
  compactAssistantSession: async (input: {
    sessionId: string
    turnId: string
    parentUserMessageId: string
    auto: boolean
  }) => {
    if (state.compactionFails) throw new Error("summary model failed")
    state.compactions.push({
      sessionId: input.sessionId,
      turnId: input.turnId,
      parentUserMessageId: input.parentUserMessageId,
      auto: input.auto,
    })
    return { compacted: true }
  },
}))
mock.module("#lib/server/assistant-turns.ts", () => ({
  claimAssistantTurn: async (scope: { tenantId: string; userId: string; sessionId: string }) => {
    state.claims.push(scope)
    if (state.busy) throw new ApiError(409, "Another assistant turn is running in this session", "session_busy")
    return {
      turnId: TURN,
      signal: new AbortController().signal,
      release: async () => {
        state.released += 1
      },
    }
  },
}))
mock.module("#lib/server/assistant-events.ts", () => ({
  emitAssistantEvent: (audience: { tenantId: string; userId: string }, event: AssistantApi.Event) => {
    state.emitted.push({ audience, event })
  },
}))

const routeModule = await import("./+server")
const { POST } = routeModule

function compactionPath(sessionId: string): string {
  return `/api/v1/assistant/sessions/${sessionId}/compactions`
}

function send(sessionId: string, body: unknown = {}, key: string | null = crypto.randomUUID()) {
  const request = jsonRequest(compactionPath(sessionId), {
    method: "POST",
    body,
    headers: key === null ? {} : { "idempotency-key": key },
  })
  return POST({ request, params: { sessionId } } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  state.busy = false
  state.compactionFails = false
  state.claims.length = 0
  state.released = 0
  state.compactions.length = 0
  state.emitted.length = 0
})

describe("POST /api/v1/assistant/sessions/[sessionId]/compactions", () => {
  it("exports only POST and is CSRF-guarded", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["POST"])
    expect(requiresCsrfCheck(compactionPath(OWN_SESSION), "POST")).toBe(true)
  })

  it("refuses unauthenticated callers with 401", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await send(OWN_SESSION)).status).toBe(401)
    expect(state.claims).toEqual([])
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await send(OWN_SESSION)).status).toBe(403)
    expect(state.claims).toEqual([])
  })

  it("answers 404 for another user's session", async () => {
    expect((await send(FOREIGN_SESSION)).status).toBe(404)
    expect(state.claims).toEqual([])
  })

  it("rejects a malformed id, a missing Idempotency-Key and a non-empty body with 400", async () => {
    expect((await send("nope")).status).toBe(400)
    expect((await send(OWN_SESSION, {}, null)).status).toBe(400)
    expect((await send(OWN_SESSION, { force: true })).status).toBe(400)
    expect(state.claims).toEqual([])
  })

  it("answers 202, compacts under the claimed turn and reports the outcome over events", async () => {
    const response = await send(OWN_SESSION)
    expect(response.status).toBe(202)
    const { data } = (await response.json()) as { data: AssistantApi.AcceptedCompaction }
    expect(data).toEqual({ sessionId: OWN_SESSION, turnId: TURN })
    await eventually(() => state.released === 1)
    expect(state.claims).toEqual([{ tenantId: TENANT, userId: CALLER, sessionId: OWN_SESSION }])
    expect(state.compactions).toEqual([
      { sessionId: OWN_SESSION, turnId: TURN, parentUserMessageId: LAST_USER_MESSAGE, auto: false },
    ])
    expect(state.emitted.map((entry) => entry.event)).toEqual([
      { type: "session.turn.started", sessionId: OWN_SESSION, turnId: TURN, kind: "compaction" },
      { type: "session.turn.finished", sessionId: OWN_SESSION, turnId: TURN },
    ])
  })

  it("replays a repeated Idempotency-Key with 200 and starts nothing new", async () => {
    const key = crypto.randomUUID()
    expect((await send(OWN_SESSION, {}, key)).status).toBe(202)
    await eventually(() => state.released === 1)
    const replay = await send(OWN_SESSION, {}, key)
    expect(replay.status).toBe(200)
    expect(state.claims).toHaveLength(1)
  })

  it("answers 409 session_busy while another turn runs", async () => {
    state.busy = true
    const response = await send(OWN_SESSION)
    expect(response.status).toBe(409)
    expect(state.emitted).toEqual([])
  })

  it("reports a failed compaction as session.turn.failed with a generic message", async () => {
    state.compactionFails = true
    expect((await send(OWN_SESSION)).status).toBe(202)
    await eventually(() => state.released === 1)
    const failed = state.emitted.at(-1)?.event
    expect(failed).toMatchObject({ type: "session.turn.failed", code: "assistant_request_failed" })
    expect(JSON.stringify(failed)).not.toContain("summary model failed")
  })
})
