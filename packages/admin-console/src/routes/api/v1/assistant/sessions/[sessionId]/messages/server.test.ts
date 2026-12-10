import { beforeEach, describe, expect, it, mock } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { Page } from "@vindcom/platform-core/http/page"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  FOREIGN_SESSION,
  OWN_SESSION,
  PERSONA,
  assistantAccess,
  installAssistantAccessMocks,
  jsonRequest,
  resetAssistantAccess,
} from "#lib/server/assistant-route.test-support.ts"

const USER_MESSAGE = "a0000000-0000-4000-8000-000000000001"
const REPLY = "a0000000-0000-4000-8000-000000000002"
const SUMMARY = "a0000000-0000-4000-8000-000000000003"

function row(id: string, sortKey: string, values: Record<string, unknown>) {
  return {
    id,
    sessionId: OWN_SESSION,
    sortKey,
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
    createdAt: new Date(5_000),
    ...values,
  }
}

const ROWS = [
  row(USER_MESSAGE, "k1", { role: "user" }),
  row(REPLY, "k2", { tokensInput: 12, tokensOutput: 4, finishReason: "stop" }),
  row(SUMMARY, "k3", { summary: true }),
]

const NEWEST_FIRST_ROWS = [...ROWS].reverse()

const PARTS = [
  { messageId: USER_MESSAGE, type: "text", content: "hello" },
  { messageId: REPLY, type: "text", content: "hi " },
  { messageId: REPLY, type: "text", content: "there" },
  { messageId: SUMMARY, type: "text", content: "summary" },
]

const state = { limits: [] as number[], cleared: 0, active: false }

installAssistantAccessMocks(mock.module)

mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantPersonaName: async () => PERSONA,
}))

mock.module("#lib/server/assistant-turns.ts", () => ({
  isAssistantTurnActive: async () => state.active,
}))

mock.module("#db", () => ({
  db: () => ({
    select: (projection?: unknown) => ({
      from: () => ({
        where: () => ({
          orderBy: () =>
            projection === undefined
              ? {
                  limit: async (count: number) => {
                    state.limits.push(count)
                    return NEWEST_FIRST_ROWS.slice(0, count)
                  },
                }
              : Promise.resolve(PARTS),
        }),
      }),
    }),
    delete: () => ({
      where: async () => {
        state.cleared += 1
      },
    }),
  }),
}))

const routeModule = await import("./+server")
const { DELETE, GET } = routeModule

function messagesPath(sessionId: string, query = ""): string {
  return `/api/v1/assistant/sessions/${sessionId}/messages${query}`
}

function list(sessionId: string, query = "") {
  return GET({ request: jsonRequest(messagesPath(sessionId, query)), params: { sessionId } } as never)
}

beforeEach(() => {
  resetAssistantAccess()
  state.limits.length = 0
  state.cleared = 0
  state.active = false
})

describe("GET /api/v1/assistant/sessions/[sessionId]/messages", () => {
  it("exports GET and DELETE, and guards DELETE with CSRF", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["DELETE", "GET"])
    expect(requiresCsrfCheck(messagesPath(OWN_SESSION), "GET")).toBe(false)
    expect(requiresCsrfCheck(messagesPath(OWN_SESSION), "DELETE")).toBe(true)
  })

  it("refuses unauthenticated callers with 401", async () => {
    assistantAccess.mode = "unauthenticated"
    expect((await list(OWN_SESSION)).status).toBe(401)
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    assistantAccess.mode = "unlicensed"
    expect((await list(OWN_SESSION)).status).toBe(403)
  })

  it("answers 404 for another user's session and reads nothing", async () => {
    expect((await list(FOREIGN_SESSION)).status).toBe(404)
    expect(state.limits).toEqual([])
  })

  it("rejects malformed ids, limits, cursors and unknown parameters with 400", async () => {
    expect((await list("nope")).status).toBe(400)
    expect((await list(OWN_SESSION, "?limit=0")).status).toBe(400)
    expect((await list(OWN_SESSION, `?limit=${AssistantApi.MESSAGES_PAGE.maxLimit + 1}`)).status).toBe(400)
    expect((await list(OWN_SESSION, "?cursor=not-a-cursor")).status).toBe(400)
    expect((await list(OWN_SESSION, "?since=1")).status).toBe(400)
    expect(state.limits).toEqual([])
  })

  it("opens on the newest page in chronological order with a cursor for the older page", async () => {
    const response = await list(OWN_SESSION, "?limit=2")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = Page.list(AssistantApi.Message).parse(await response.json())
    expect(state.limits).toEqual([3])
    expect(body.data.map((message) => message.id)).toEqual([REPLY, SUMMARY])
    expect(body.data[0]).toMatchObject({
      role: "assistant",
      text: "hi \nthere",
      usage: { inputTokens: 12, outputTokens: 4, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      finishReason: "stop",
    })
    expect(body.nextCursor).not.toBeNull()
    expect((await list(OWN_SESSION, `?limit=2&cursor=${body.nextCursor}`)).status).toBe(200)
  })

  it("answers the whole transcript oldest to newest on one page", async () => {
    const body = Page.list(AssistantApi.Message).parse(await (await list(OWN_SESSION)).json())
    expect(body.data.map((message) => message.id)).toEqual([USER_MESSAGE, REPLY, SUMMARY])
    expect(body.data[0]).toMatchObject({ role: "user", kind: "chat", text: "hello", usage: null })
  })

  it("marks compaction summaries and refuses a cursor minted for another session", async () => {
    const body = Page.list(AssistantApi.Message).parse(await (await list(OWN_SESSION)).json())
    expect(body.data.find((message) => message.id === SUMMARY)?.kind).toBe("compaction")
    expect(body.nextCursor).toBeNull()
    const foreignCursor = Buffer.from(
      JSON.stringify({ v: 1, k: `assistant-messages:${FOREIGN_SESSION}`, p: ["k1", USER_MESSAGE] }),
      "utf8",
    ).toString("base64url")
    expect((await list(OWN_SESSION, `?cursor=${foreignCursor}`)).status).toBe(400)
  })
})

describe("DELETE /api/v1/assistant/sessions/[sessionId]/messages", () => {
  function clear(sessionId: string) {
    return DELETE({
      request: jsonRequest(messagesPath(sessionId), { method: "DELETE" }),
      params: { sessionId },
    } as never)
  }

  it("answers 409 while a turn is running and clears nothing", async () => {
    state.active = true
    expect((await clear(OWN_SESSION)).status).toBe(409)
    expect(state.cleared).toBe(0)
  })

  it("clears the caller's messages", async () => {
    const response = await clear(OWN_SESSION)
    expect(response.status).toBe(204)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(state.cleared).toBe(1)
  })

  it("answers 404 for another user's session and clears nothing", async () => {
    expect((await clear(FOREIGN_SESSION)).status).toBe(404)
    expect(state.cleared).toBe(0)
  })
})
