import { beforeEach, describe, expect, it, mock } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualChatUtils from "#lib/server/chat-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const CALLER = "22220000-0000-4000-8000-000000000002"
const OTHER_USER = "33330000-0000-4000-8000-000000000003"

type AuthMode = "ok" | "unauthenticated" | "unlicensed"

type Listener = (event: Record<string, unknown>) => void

const state = {
  authMode: "ok" as AuthMode,
  resolvedUsers: [] as string[],
  listeners: new Map<string, Set<Listener>>(),
  redisUp: true,
  audiences: [] as Array<{ tenantId: string; userId: string }>,
}

function emit(userId: string, event: Record<string, unknown>) {
  for (const listener of state.listeners.get(userId) ?? []) listener(event)
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (state.authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "subject-1", email: "user@example.test", roles: [], session: { id: "auth-1" } }
  },
}))

import * as actualLicenseFeatures from "#lib/server/license-features.ts"
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicenseFeatures,
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (state.authMode === "unlicensed" && feature === "consoleAssistant") {
      throw new ApiError(403, "Feature not licensed")
    }
  },
}))

mock.module("#lib/server/chat-utils.ts", () => ({
  ...actualChatUtils,
  resolveUserId: async () => {
    state.resolvedUsers.push(CALLER)
    return CALLER
  },
}))

mock.module("#lib/server/assistant-events.ts", () => ({
  subscribeAssistantEvents: async (audience: { tenantId: string; userId: string }, listener: Listener) => {
    if (!state.redisUp) return null
    state.audiences.push(audience)
    const userId = audience.userId
    const set = state.listeners.get(userId) ?? new Set<Listener>()
    state.listeners.set(userId, new Set([...set, listener]))
    return () => {
      const current = state.listeners.get(userId) ?? new Set<Listener>()
      state.listeners.set(userId, new Set([...current].filter((entry) => entry !== listener)))
    }
  },
}))

const { GET } = await import("./+server")

const SESSION = "44440000-0000-4000-8000-000000000004"
const OTHER_SESSION = "55550000-0000-4000-8000-000000000005"
const TURN = "66660000-0000-4000-8000-000000000006"

type Frame = { id?: string; event?: string; retry?: string; data?: string }

function open(query = "", controller = new AbortController(), headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost/api/v1/assistant/events${query}`, {
    signal: controller.signal,
    headers,
  })
  return { response: GET({ request } as never), controller }
}

function parseBlock(block: string): Frame {
  return Object.fromEntries(
    block
      .split("\n")
      .filter((line) => line.length > 0 && !line.startsWith(":"))
      .map((line) => {
        const index = line.indexOf(":")
        return [line.slice(0, index), line.slice(index + 1).trimStart()]
      }),
  ) as Frame
}

async function readFrames(response: Response, count: number): Promise<Frame[]> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const frames: Frame[] = []
  let buffer = ""
  while (frames.length < count) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    const blocks = buffer.split("\n\n")
    buffer = blocks.pop() ?? ""
    frames.push(...blocks.map(parseBlock).filter((frame) => Object.keys(frame).length > 0))
  }
  reader.releaseLock()
  return frames
}

function finished(sessionId: string) {
  return { type: "session.turn.finished", sessionId, turnId: TURN }
}

function listenerCount(userId: string): number {
  return state.listeners.get(userId)?.size ?? 0
}

beforeEach(() => {
  state.authMode = "ok"
  state.resolvedUsers.length = 0
  state.listeners.clear()
  state.redisUp = true
  state.audiences.length = 0
})

describe("GET /api/v1/assistant/events", () => {
  it("refuses unauthenticated callers with 401 and subscribes nobody", async () => {
    state.authMode = "unauthenticated"
    const { response } = open()
    expect((await response).status).toBe(401)
    expect(state.resolvedUsers).toEqual([])
    expect(listenerCount(CALLER)).toBe(0)
  })

  it("refuses tenants without the console assistant licence with 403", async () => {
    state.authMode = "unlicensed"
    const { response } = open()
    expect((await response).status).toBe(403)
    expect(listenerCount(CALLER)).toBe(0)
  })

  it("rejects an unknown query parameter or a malformed session id with 400", async () => {
    expect((await open("?userId=" + OTHER_USER).response).status).toBe(400)
    expect((await open("?sessionId=not-a-uuid").response).status).toBe(400)
    expect(listenerCount(OTHER_USER)).toBe(0)
    expect(listenerCount(CALLER)).toBe(0)
  })

  it("is a read-only stream outside the CSRF check, while writes to the path stay CSRF-guarded", () => {
    expect(requiresCsrfCheck("/api/v1/assistant/events", "GET")).toBe(false)
    expect(requiresCsrfCheck("/api/v1/assistant/events", "POST")).toBe(true)
  })

  it("exports only GET", async () => {
    const routeModule = await import("./+server")
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
  })

  it("streams with no-store caching and a retry hint first", async () => {
    const { response, controller } = open()
    const result = await response
    expect(result.status).toBe(200)
    expect(result.headers.get("content-type")?.startsWith("text/event-stream")).toBe(true)
    expect(result.headers.get("cache-control")).toBe("no-store")
    const [first] = await readFrames(result, 1)
    expect(Number(first?.retry)).toBeGreaterThan(0)
    controller.abort()
  })

  it("delivers only the caller's own events as named frames with an id", async () => {
    const { response, controller } = open()
    const result = await response
    await readFrames(result, 1)
    emit(OTHER_USER, { type: "message.text.appended", sessionId: SESSION, messageId: TURN, delta: "secret" })
    emit(CALLER, finished(SESSION))
    const [frame] = await readFrames(result, 1)
    expect(frame?.event).toBe("session.turn.finished")
    expect(frame?.id).toBeTruthy()
    expect(JSON.parse(frame?.data ?? "{}")).toEqual(finished(SESSION))
    expect(JSON.stringify(frame)).not.toContain("secret")
    expect(listenerCount(OTHER_USER)).toBe(0)
    controller.abort()
  })

  it("filters to one session when sessionId is given", async () => {
    const { response, controller } = open(`?sessionId=${SESSION}`)
    const result = await response
    await readFrames(result, 1)
    emit(CALLER, finished(OTHER_SESSION))
    emit(CALLER, finished(SESSION))
    const [frame] = await readFrames(result, 1)
    expect(JSON.parse(frame?.data ?? "{}").sessionId).toBe(SESSION)
    controller.abort()
  })

  it("asks a resuming client to resync", async () => {
    const { response, controller } = open("", new AbortController(), { "last-event-id": "7" })
    const frames = await readFrames(await response, 2)
    expect(frames[1]?.event).toBe("stream.resync_required")
    controller.abort()
  })

  it("subscribes to the caller's own tenant and user channel", async () => {
    const { response, controller } = open()
    await response
    expect(state.audiences).toEqual([{ tenantId: TENANT, userId: CALLER }])
    controller.abort()
  })

  it("answers 503 with Retry-After when the event channel is not available", async () => {
    state.redisUp = false
    const { response } = open()
    const result = await response
    expect(result.status).toBe(503)
    expect(Number(result.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(listenerCount(CALLER)).toBe(0)
  })

  it("unsubscribes when the client disconnects", async () => {
    const { response, controller } = open()
    await response
    expect(listenerCount(CALLER)).toBe(1)
    controller.abort()
    expect(listenerCount(CALLER)).toBe(0)
  })
})
