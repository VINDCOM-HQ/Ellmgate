import { describe, expect, it } from "bun:test"
import { createAssistantClient, parseAssistantEvent } from "./assistant-client"

const SESSION = "44440000-0000-4000-8000-000000000004"
const TURN = "66660000-0000-4000-8000-000000000006"
const USER_MESSAGE = "77770000-0000-4000-8000-000000000007"
const KEY = "key-0123456789abcdef"

type Call = { path: string; init?: RequestInit }

function recorder(reply: (path: string) => Response) {
  const calls: Call[] = []
  const fetchConsole = async (path: string, init?: RequestInit) => {
    calls.push({ path, init })
    return reply(path)
  }
  return { calls, fetchConsole }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

describe("assistant client", () => {
  it("starts a turn on the turns collection with an Idempotency-Key and reads the 202 body", async () => {
    const { calls, fetchConsole } = recorder(() =>
      json({ data: { sessionId: SESSION, turnId: TURN, userMessageId: USER_MESSAGE } }, 202),
    )
    const client = createAssistantClient(
      fetchConsole,
      async () => json({ data: [] }),
      () => KEY,
    )
    const accepted = await client.startTurn(SESSION, { text: "hi", context: { route: "/", breadcrumbs: [] } })
    expect(accepted).toEqual({ sessionId: SESSION, turnId: TURN, userMessageId: USER_MESSAGE })
    expect(calls[0]?.path).toBe(`/api/v1/assistant/sessions/${SESSION}/turns`)
    expect(calls[0]?.init?.method).toBe("POST")
    expect(new Headers(calls[0]?.init?.headers).get("idempotency-key")).toBe(KEY)
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ text: "hi", context: { route: "/", breadcrumbs: [] } })
  })

  it("creates a session with an Idempotency-Key", async () => {
    const session = {
      id: SESSION,
      title: "Console assistant",
      persona: "console-assistant",
      providerId: "openai",
      modelId: "gpt-test",
      createdAt: "2026-11-18T00:00:00Z",
      updatedAt: "2026-11-18T00:00:00Z",
    }
    const { calls, fetchConsole } = recorder(() => json({ data: session }, 201))
    const client = createAssistantClient(
      fetchConsole,
      async () => json({ data: [] }),
      () => KEY,
    )
    await client.createSession({ title: "Console assistant" }).catch(() => undefined)
    expect(calls[0]?.path).toBe("/api/v1/assistant/sessions")
    expect(calls[0]?.init?.method).toBe("POST")
    expect(new Headers(calls[0]?.init?.headers).get("idempotency-key")).toBe(KEY)
  })

  it("cancels a turn by its id through the cancellation sub-resource", async () => {
    const { calls, fetchConsole } = recorder(() => json({ data: { sessionId: SESSION, turnId: TURN } }, 202))
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    await client.cancelTurn(SESSION, TURN)
    expect(calls[0]?.path).toBe(`/api/v1/assistant/sessions/${SESSION}/turns/${TURN}/cancellation`)
    expect(calls[0]?.init?.method).toBe("POST")
  })

  it("starts a compaction with an Idempotency-Key", async () => {
    const { calls, fetchConsole } = recorder(() => json({ data: { sessionId: SESSION, turnId: TURN } }, 202))
    const client = createAssistantClient(
      fetchConsole,
      async () => json({ data: [] }),
      () => KEY,
    )
    expect(await client.startCompaction(SESSION)).toEqual({ sessionId: SESSION, turnId: TURN })
    expect(calls[0]?.path).toBe(`/api/v1/assistant/sessions/${SESSION}/compactions`)
    expect(new Headers(calls[0]?.init?.headers).get("idempotency-key")).toBe(KEY)
  })

  it("reads the caller's sessions from the sessions collection", async () => {
    const session = {
      id: SESSION,
      title: "Console assistant",
      providerId: "openai",
      modelId: "gpt-test",
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T01:00:00.000Z",
    }
    const { calls, fetchConsole } = recorder((path) =>
      json(path.endsWith("/sessions") ? { data: [session] } : { data: [] }),
    )
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    expect(await client.sessions()).toEqual([session])
    expect(calls[0]?.path).toBe("/api/v1/assistant/sessions")
    expect(calls[0]?.init).toBeUndefined()
  })

  it("clears and deletes a session with DELETE", async () => {
    const { calls, fetchConsole } = recorder(() => new Response(null, { status: 204 }))
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    await client.clearSession(SESSION)
    await client.deleteSession(SESSION)
    expect(calls.map((call) => ({ path: call.path, method: call.init?.method }))).toEqual([
      { path: `/api/v1/assistant/sessions/${SESSION}/messages`, method: "DELETE" },
      { path: `/api/v1/assistant/sessions/${SESSION}`, method: "DELETE" },
    ])
  })

  it("renames a session with PATCH", async () => {
    const session = {
      id: SESSION,
      title: "Fleet usage",
      providerId: "openai",
      modelId: "gpt-test",
      createdAt: "2026-11-18T00:00:00.000Z",
      updatedAt: "2026-11-18T01:00:00.000Z",
    }
    const { calls, fetchConsole } = recorder(() => json({ data: session }))
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    expect(await client.renameSession(SESSION, "Fleet usage")).toEqual(session)
    expect(calls[0]?.path).toBe(`/api/v1/assistant/sessions/${SESSION}`)
    expect(calls[0]?.init?.method).toBe("PATCH")
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ title: "Fleet usage" })
  })

  it("reads the transcript through the newest-first page follower", async () => {
    const paths: string[] = []
    const client = createAssistantClient(
      async () => json({}),
      async (path) => {
        paths.push(path)
        return json({ data: [] })
      },
    )
    expect(await client.messages(SESSION)).toEqual([])
    expect(paths).toEqual([`/api/v1/assistant/sessions/${SESSION}/messages`])
  })

  it("refuses a reply outside the contract", async () => {
    const { fetchConsole } = recorder(() => json({ data: { sessionId: SESSION, turnID: TURN } }, 202))
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    await expect(client.startCompaction(SESSION)).rejects.toMatchObject({ code: "unexpected_reply" })
  })

  it("surfaces the house error of a refused turn", async () => {
    const { fetchConsole } = recorder(() =>
      json({ error: { code: "session_busy", message: "Another assistant turn is running", status: 409 } }, 409),
    )
    const client = createAssistantClient(fetchConsole, async () => json({ data: [] }))
    await expect(
      client.startTurn(SESSION, { text: "hi", context: { route: "/", breadcrumbs: [] } }),
    ).rejects.toMatchObject({ status: 409, code: "session_busy" })
  })
})

describe("parseAssistantEvent", () => {
  it("parses an event from the tagged union", () => {
    expect(
      parseAssistantEvent(JSON.stringify({ type: "session.turn.finished", sessionId: SESSION, turnId: TURN })),
    ).toEqual({ type: "session.turn.finished", sessionId: SESSION, turnId: TURN })
  })

  it("drops frames that are not JSON or not in the union", () => {
    expect(parseAssistantEvent("not json")).toBeNull()
    expect(parseAssistantEvent(JSON.stringify({ payload: { type: "session.status" } }))).toBeNull()
  })
})
