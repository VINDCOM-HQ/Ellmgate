import { beforeEach, describe, expect, it, mock } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualPersona from "#lib/server/assistant-persona.ts"
import { createFakePubSubRedis } from "#lib/server/fake-pubsub-redis.test-support.ts"
import {
  CALLER,
  OWN_SESSION,
  PERSONA,
  TENANT,
  assistantAccess,
  installAssistantAccessMocks,
  jsonRequest,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

type Resolution =
  | { ready: true; personaName: string; providerId: string; modelId: string }
  | { ready: false; reason: "no_permission" | "not_configured" }

const READY: Resolution = { ready: true, personaName: PERSONA, providerId: "openai", modelId: "gpt-test" }

const state = {
  resolution: READY as Resolution,
  inserted: [] as Array<Record<string, unknown>>,
  personaName: PERSONA as string | null,
  latest: [] as Array<Record<string, unknown>>,
}

installAssistantAccessMocks(mock.module)

const redis = createFakePubSubRedis()
mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => redis.command,
  getSubscriberClient: async () => redis.subscriber,
}))

mock.module("#lib/server/assistant-persona.ts", () => ({
  ...actualPersona,
  resolveConsoleAssistant: async () => state.resolution,
  resolveMatchedRoleIds: async () => [],
  getConsoleAssistantPersonaName: async () => state.personaName,
}))
mock.module("#lib/server/department-auth.ts", () => ({ getMergedPermissionFlags: async () => ({ admin: false }) }))
mock.module("#lib/server/assistant-models.ts", () => ({
  listConsoleAssistantModels: async () => ({ models: [] }),
  isConsoleAssistantModelAllowed: (_models: unknown, providerId: string, modelId: string) =>
    providerId === "anthropic" && modelId === "claude-test",
}))
mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          state.inserted.push(values)
          return [{ ...values, id: OWN_SESSION, createdAt: new Date(1_000), updatedAt: new Date(1_000) }]
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => state.latest,
          }),
        }),
        innerJoin: () => ({
          where: () => ({
            orderBy: async () => [],
          }),
        }),
      }),
    }),
  }),
}))

const routeModule = await import("./+server")
const { GET, POST } = routeModule

const PATH = "/api/v1/assistant/sessions"

const keys = { next: 0 }

function freshKey(): string {
  keys.next += 1
  return `assistant-session-key-${keys.next}`
}

function create(body: unknown = {}, key: string | null = freshKey()) {
  const headers: Record<string, string> = key === null ? {} : { "idempotency-key": key }
  return POST({ request: jsonRequest(PATH, { method: "POST", body, headers }), params: {} } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  state.resolution = READY
  state.inserted.length = 0
  state.personaName = PERSONA
  state.latest = []
})

describe("GET /api/v1/assistant/sessions", () => {
  it("is not CSRF-guarded", () => {
    expect(requiresCsrfCheck(PATH, "GET")).toBe(false)
  })

  it("refuses unauthenticated callers with 401", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await GET({ request: jsonRequest(PATH, { method: "GET" }), params: {} } as never)).status).toBe(401)
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await GET({ request: jsonRequest(PATH, { method: "GET" }), params: {} } as never)).status).toBe(403)
  })

  it("answers an empty list when this user has no assistant session", async () => {
    const response = await GET({ request: jsonRequest(PATH, { method: "GET" }), params: {} } as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [] })
  })

  it("answers the caller's assistant sessions newest first", async () => {
    state.latest = [
      {
        id: OWN_SESSION,
        title: "Console assistant",
        modelProvider: "openai",
        modelId: "gpt-test",
        createdAt: new Date("2026-11-18T00:00:00.000Z"),
        updatedAt: new Date("2026-11-18T01:00:00.000Z"),
      },
    ]
    const response = await GET({ request: jsonRequest(PATH, { method: "GET" }), params: {} } as never)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: [
        {
          id: OWN_SESSION,
          title: "Console assistant",
          providerId: "openai",
          modelId: "gpt-test",
          createdAt: "2026-11-18T00:00:00.000Z",
          updatedAt: "2026-11-18T01:00:00.000Z",
        },
      ],
    })
  })
})

describe("POST /api/v1/assistant/sessions", () => {
  it("exports GET and POST and guards POST with CSRF", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"])
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("refuses unauthenticated callers with 401 and stores nothing", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await create()).status).toBe(401)
    expect(state.inserted).toEqual([])
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await create()).status).toBe(403)
    expect(state.inserted).toEqual([])
  })

  it("refuses a caller whose role may not use the persona with 403", async () => {
    state.resolution = { ready: false, reason: "no_permission" }
    expect((await create()).status).toBe(403)
    expect(state.inserted).toEqual([])
  })

  it("rejects unknown fields, OpenCode casing and over-long titles with 400", async () => {
    expect((await create({ projectID: TENANT })).status).toBe(400)
    expect((await create({ model: { providerID: "openai", modelID: "gpt-test" } })).status).toBe(400)
    expect((await create({ title: "x".repeat(AssistantApi.MAX_TITLE_LENGTH + 1) })).status).toBe(400)
    expect(state.inserted).toEqual([])
  })

  it("rejects a model the persona does not allow with 400 model_not_available", async () => {
    const response = await create({ model: { providerId: "openai", modelId: "other" } })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("model_not_available")
    expect(state.inserted).toEqual([])
  })

  it("creates an owner-scoped session with 201, a Location header and the resolved model", async () => {
    const response = await create()
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe(`${PATH}/${OWN_SESSION}`)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: unknown }
    expect(AssistantApi.Session.parse(body.data)).toMatchObject({
      id: OWN_SESSION,
      title: "Console assistant",
      providerId: "openai",
      modelId: "gpt-test",
    })
    expect(state.inserted).toEqual([
      expect.objectContaining({
        tenantId: TENANT,
        userId: CALLER,
        persona: PERSONA,
        modelProvider: "openai",
        modelId: "gpt-test",
      }),
    ])
  })

  it("requires a well-formed Idempotency-Key and stores nothing without one", async () => {
    const missing = await create({}, null)
    expect(missing.status).toBe(400)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_required")
    const malformed = await create({}, "bad key with spaces")
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe("invalid_idempotency_key")
    expect(state.inserted).toEqual([])
  })

  it("replays a repeated Idempotency-Key with 200 and the same Location, creating one session", async () => {
    const key = freshKey()
    const first = await create({ title: "Budgets" }, key)
    expect(first.status).toBe(201)
    const replay = await create({ title: "Budgets" }, key)
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe(`${PATH}/${OWN_SESSION}`)
    expect(((await replay.json()) as { data: { id: string } }).data.id).toBe(OWN_SESSION)
    expect(state.inserted).toHaveLength(1)
  })

  it("answers 409 idempotency_key_reused when the key comes back with a different body", async () => {
    const key = freshKey()
    expect((await create({ title: "One" }, key)).status).toBe(201)
    const reused = await create({ title: "Two" }, key)
    expect(reused.status).toBe(409)
    expect(((await reused.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_reused")
    expect(state.inserted).toHaveLength(1)
  })

  it("stores an allowed model the caller chose", async () => {
    const response = await create({ title: "Budgets", model: { providerId: "anthropic", modelId: "claude-test" } })
    expect(response.status).toBe(201)
    expect(state.inserted[0]).toMatchObject({ title: "Budgets", modelProvider: "anthropic", modelId: "claude-test" })
  })
})
