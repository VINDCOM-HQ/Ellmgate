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
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const redis = createFakePubSubRedis()

const state = {
  busy: false,
  streamFails: false,
  claims: [] as Array<{ tenantId: string; userId: string; sessionId: string }>,
  released: 0,
  inserts: 0,
  streamSignals: [] as AbortSignal[],
  emitted: [] as Array<{ audience: { tenantId: string; userId: string }; event: AssistantApi.Event }>,
}

const turnController = { current: new AbortController() }

type Chain = PromiseLike<unknown[]> & { readonly [key: string]: (...args: unknown[]) => Chain }

function chain(resolve: () => unknown[]): Chain {
  return new Proxy({} as Chain, {
    get: (_target, property) =>
      property === "then"
        ? (onFulfilled?: (value: unknown[]) => unknown, onRejected?: (reason: unknown) => unknown) =>
            Promise.resolve(resolve()).then(onFulfilled, onRejected)
        : () => chain(resolve),
  })
}

function messageRow(values: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    sessionId: OWN_SESSION,
    role: "assistant",
    mode: null,
    summary: false,
    modelProvider: "openai",
    modelId: "gpt-test",
    tokensInput: 0,
    tokensOutput: 0,
    tokensReasoning: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    finishReason: null,
    createdAt: new Date(3_000),
    ...values,
  }
}

const LLM_CONFIG = {
  providerId: "openai",
  modelId: "gpt-test",
  providerConfigEnc: null,
  pricing: null,
}

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => redis.command,
  getSubscriberClient: async () => redis.subscriber,
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => chain(() => [LLM_CONFIG]),
    insert: () => ({
      values: (values: Record<string, unknown>) =>
        chain(() => {
          state.inserts += 1
          return [messageRow(values)]
        }),
    }),
    update: () => chain(() => [messageRow()]),
  }),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))
mock.module("#lib/server/secret-fields.ts", () => ({ readTenantField: async () => ({ apiKey: "k" }) }))

mock.module("#lib/server/assistant-turns.ts", () => ({
  claimAssistantTurn: async (scope: { tenantId: string; userId: string; sessionId: string }) => {
    state.claims.push(scope)
    if (state.busy) {
      throw new ApiError(409, "Another assistant turn is running in this session", "session_busy", {
        details: { sessionId: scope.sessionId },
      })
    }
    turnController.current = new AbortController()
    return {
      turnId: TURN,
      signal: turnController.current.signal,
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

mock.module("#lib/server/chat-enterprise.ts", () => ({
  enforceLicense: async () => undefined,
  enforceTenantEnabled: async () => undefined,
  enforceUsageLimits: async () => undefined,
}))
mock.module("#lib/server/usage-attribution.ts", () => ({
  resolveUsageAttribution: async () => ({ departmentId: null }),
}))
mock.module("#lib/server/usage-pricing.ts", () => ({ resolveMessageCostMicroCents: async () => 0 }))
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
mock.module("#lib/server/assistant-prompt.ts", () => ({ buildAssistantSystemPrompts: async () => [] }))
mock.module("#lib/server/assistant-tools.ts", () => ({ createAssistantToolContext: async () => ({}) }))
mock.module("#lib/server/assistant-engine.ts", () => ({
  streamAssistantChat: async (input: { abort: AbortSignal; onDelta: (delta: string) => void }) => {
    state.streamSignals.push(input.abort)
    if (state.streamFails) throw new Error("upstream failed")
    input.onDelta("hel")
    input.onDelta("lo")
    return {
      usage: { promptTokens: 1, completionTokens: 1, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      finishReason: "stop",
    }
  },
}))
mock.module("#lib/server/gateway-chat-url.ts", () => ({
  gatewayChatBaseUrl: () => "http://gw",
}))
mock.module("#lib/server/console-gateway-assertion.ts", () => ({
  consoleAssistantGateway: () => ({ serviceToken: "service-token", assert: async () => "assertion" }),
}))
mock.module("#lib/server/assistant-models.ts", () => ({
  isConsoleAssistantModelAllowed: (_models: unknown, providerId: string) => providerId === "openai",
  listConsoleAssistantModels: async () => ({ models: [] }),
}))
mock.module("#lib/server/assistant-memory-config.ts", () => ({
  loadAssistantContextPolicy: async () => ({ autoCompaction: false, compactionThresholdPercent: null }),
}))
mock.module("#lib/server/assistant-compaction-model.ts", () => ({
  modelLimits: async () => ({ context: 128_000, output: 8_192 }),
}))
mock.module("#lib/server/assistant-compaction-run.ts", () => ({
  buildAssistantConversationMessages: async () => [],
  compactAssistantSession: async () => ({ compacted: false }),
  canAutoCompactSession: () => false,
  currentPromptTokens: () => 0,
  loadAssistantSessionHistory: async () => [],
}))

const routeModule = await import("./+server")
const { POST } = routeModule

const CONTEXT = { route: "/", breadcrumbs: [] }
const VALID_BODY = { text: "hi", context: CONTEXT }

function turnPath(sessionId: string): string {
  return `/api/v1/assistant/sessions/${sessionId}/turns`
}

function send(sessionId: string, body: unknown = VALID_BODY, key: string | null = crypto.randomUUID()) {
  const request = jsonRequest(turnPath(sessionId), {
    method: "POST",
    body,
    headers: key === null ? {} : { "idempotency-key": key },
  })
  return POST({ request, params: { sessionId } } as never)
}

function emittedTypes(): string[] {
  return state.emitted.map((entry) => entry.event.type)
}

async function errorCode(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error?: { code?: string } }).error?.code
}

beforeEach(() => {
  resetAssistantAccess()
  state.busy = false
  state.streamFails = false
  state.claims.length = 0
  state.released = 0
  state.inserts = 0
  state.streamSignals.length = 0
  state.emitted.length = 0
})

describe("POST /api/v1/assistant/sessions/[sessionId]/turns access", () => {
  it("exports only POST", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["POST"])
  })

  it("refuses unauthenticated callers with 401 and claims nothing", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await send(OWN_SESSION)).status).toBe(401)
    expect(state.claims).toEqual([])
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await send(OWN_SESSION)).status).toBe(403)
    expect(state.claims).toEqual([])
  })

  it("is CSRF-guarded", () => {
    expect(requiresCsrfCheck(turnPath(OWN_SESSION), "POST")).toBe(true)
  })

  it("answers 404 for another user's session and claims nothing", async () => {
    expect((await send(FOREIGN_SESSION)).status).toBe(404)
    expect(state.claims).toEqual([])
  })
})

describe("POST /api/v1/assistant/sessions/[sessionId]/turns validation", () => {
  it("rejects a session id that is not a UUID with 400", async () => {
    expect((await send("not-a-session")).status).toBe(400)
    expect(state.claims).toEqual([])
  })

  it("requires a well-formed Idempotency-Key", async () => {
    const missing = await send(OWN_SESSION, VALID_BODY, null)
    expect(missing.status).toBe(400)
    expect(await errorCode(missing)).toBe("idempotency_key_required")
    const malformed = await send(OWN_SESSION, VALID_BODY, "short")
    expect(malformed.status).toBe(400)
    expect(await errorCode(malformed)).toBe("invalid_idempotency_key")
    expect(state.claims).toEqual([])
  })

  it("rejects blank text, unknown fields and OpenCode casing with 400", async () => {
    expect((await send(OWN_SESSION, { text: "   ", context: CONTEXT })).status).toBe(400)
    expect((await send(OWN_SESSION, { parts: [{ type: "text", text: "hi" }], context: CONTEXT })).status).toBe(400)
    expect(
      (await send(OWN_SESSION, { ...VALID_BODY, model: { providerID: "openai", modelID: "gpt-test" } })).status,
    ).toBe(400)
    expect((await send(OWN_SESSION, { ...VALID_BODY, projectID: TENANT })).status).toBe(400)
    expect(state.claims).toEqual([])
  })

  it("rejects a model the persona does not allow with 400 model_not_available", async () => {
    const response = await send(OWN_SESSION, { ...VALID_BODY, model: { providerId: "other", modelId: "x" } })
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe("model_not_available")
    expect(state.claims).toEqual([])
  })
})

describe("POST /api/v1/assistant/sessions/[sessionId]/turns acceptance", () => {
  it("answers 202 with the turn ids and streams the reply only over events", async () => {
    const response = await send(OWN_SESSION)
    expect(response.status).toBe(202)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { data } = (await response.json()) as { data: AssistantApi.AcceptedTurn }
    expect(AssistantApi.AcceptedTurn.parse(data)).toEqual(data)
    expect(data.sessionId).toBe(OWN_SESSION)
    expect(data.turnId).toBe(TURN)
    await eventually(() => state.released === 1)
    expect(state.claims).toEqual([{ tenantId: TENANT, userId: CALLER, sessionId: OWN_SESSION }])
    expect(state.streamSignals).toEqual([turnController.current.signal])
    expect(emittedTypes()).toEqual([
      "session.turn.started",
      "message.created",
      "message.created",
      "message.text.appended",
      "message.text.appended",
      "message.completed",
      "session.turn.finished",
    ])
    const deltas = state.emitted.flatMap((entry) =>
      entry.event.type === "message.text.appended" ? [entry.event.delta] : [],
    )
    expect(deltas).toEqual(["hel", "lo"])
    expect(state.emitted.every((entry) => AssistantApi.Event.safeParse(entry.event).success)).toBe(true)
    expect(state.emitted.every((entry) => entry.audience.tenantId === TENANT && entry.audience.userId === CALLER)).toBe(
      true,
    )
  })

  it("replays the accepted turn for a repeated Idempotency-Key without starting another", async () => {
    const key = crypto.randomUUID()
    const first = await send(OWN_SESSION, VALID_BODY, key)
    expect(first.status).toBe(202)
    await eventually(() => state.released === 1)
    const replay = await send(OWN_SESSION, VALID_BODY, key)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(await first.json())
    expect(state.claims).toHaveLength(1)
  })

  it("answers 409 when an Idempotency-Key is reused for a different body", async () => {
    const key = crypto.randomUUID()
    expect((await send(OWN_SESSION, VALID_BODY, key)).status).toBe(202)
    await eventually(() => state.released === 1)
    const reused = await send(OWN_SESSION, { text: "something else", context: CONTEXT }, key)
    expect(reused.status).toBe(409)
    expect(await errorCode(reused)).toBe("idempotency_key_reused")
  })

  it("answers 409 session_busy while another turn runs and writes nothing", async () => {
    state.busy = true
    const response = await send(OWN_SESSION)
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatchObject({ code: "session_busy", details: { sessionId: OWN_SESSION } })
    expect(state.inserts).toBe(0)
    expect(state.emitted).toEqual([])
  })

  it("reports a failed model call as session.turn.failed and releases the turn", async () => {
    state.streamFails = true
    expect((await send(OWN_SESSION)).status).toBe(202)
    await eventually(() => emittedTypes().includes("session.turn.failed"))
    expect(state.released).toBe(1)
    const failed = state.emitted.at(-1)?.event
    expect(failed).toMatchObject({
      type: "session.turn.failed",
      sessionId: OWN_SESSION,
      turnId: TURN,
      code: "assistant_request_failed",
      message: "Assistant request failed",
    })
    expect(JSON.stringify(failed)).not.toContain("upstream failed")
  })
})
