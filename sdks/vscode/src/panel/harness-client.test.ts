import { afterEach, describe, expect, it } from "bun:test"
import { AgentBridge } from "./agent-bridge"
import { HarnessClient } from "./harness-client"
import { operationOf, recordedExchange, replay } from "./engine-exchanges.test-support"

type Seen = { method: string; operationId: string | undefined; path: string; body: unknown; headers: Record<string, string> }

const seen: Seen[] = []
afterEach(() => seen.splice(0))

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const LESSON = "lsn_0123456789abcdef"

function client(responses: Record<string, () => Response>): HarnessClient {
  const request = ((url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const parsed = new URL(url)
    const method = init?.method ?? "GET"
    const operationId = operationOf(method, parsed.pathname)
    const raw = typeof init?.body === "string" ? init.body : ""
    seen.push({ method, operationId, path: parsed.pathname, body: raw ? JSON.parse(raw) : undefined, headers: init?.headers ?? {} })
    const answer = operationId ? new Map(Object.entries(responses)).get(operationId) : undefined
    return Promise.resolve(answer ? answer() : new Response("unexpected", { status: 500 }))
  }) as unknown as ConstructorParameters<typeof AgentBridge>[2]
  const bridge = new AgentBridge(
    { baseUrl: "http://engine.test", authHeader: "Basic abc", directory: "/work" },
    { onEvent: () => undefined, onStreamError: () => undefined },
    request,
  )
  return new HarnessClient((pathname, init) => bridge.engineRequest(pathname, init))
}

describe("HarnessClient sub-agents and cost", () => {
  it("reads the sub-agent tree of a session in the engine's order", async () => {
    const harness = client({ listSubAgents: () => replay(recordedExchange("listSubAgents", "tree")) })
    const runs = await harness.subAgents(ROOT)
    expect(seen.map((entry) => entry.operationId)).toEqual(["listSubAgents"])
    expect(seen[0].path).toBe(`/api/v1/sessions/${ROOT}/sub-agents`)
    expect(runs?.map((run) => [run.agent, run.status])).toEqual([["general", "waiting"], ["explore", "finished"], ["build", "queued"]])
    expect(runs?.[0].scope).toEqual(["src/parser/**"])
    expect(runs?.[2].probe?.index).toBe(1)
  })

  it("has no tree when the engine refuses or answers outside the contract", async () => {
    expect(await client({ listSubAgents: () => new Response("no", { status: 404 }) }).subAgents(ROOT)).toBeUndefined()
    expect(await client({ listSubAgents: () => Response.json({ data: [{ sessionId: "x" }] }) }).subAgents(ROOT)).toBeUndefined()
  })

  it("reads the session's title, parent and own, sub-agent and per-persona cost", async () => {
    const harness = client({ getSession: () => replay(recordedExchange("getSession", "usage")) })
    const session = await harness.session(ROOT)
    expect(session?.id).toBe(ROOT)
    expect(session?.title).toBeString()
    expect(session?.parentId).toBeUndefined()
    expect(session?.usage?.own.costUsd).toBe(0.05)
    expect(session?.usage?.subtree.costUsd).toBe(0.07)
    expect(session?.usage?.byPersona.map((entry) => entry.persona)).toEqual(["build", "explore", "general"])
    const none = client({ getSession: () => replay(recordedExchange("getSession", "basic")) })
    expect((await none.session(ROOT))?.usage).toBeUndefined()
  })

  it("has no session when the engine refuses or answers outside the contract", async () => {
    expect(await client({ getSession: () => new Response("no", { status: 404 }) }).session(ROOT)).toBeUndefined()
    expect(await client({ getSession: () => Response.json({ data: { id: ROOT } }) }).session(ROOT)).toBeUndefined()
  })
})

describe("HarnessClient trigger results", () => {
  it("reads the earlier check results of a session and its sub-agents, oldest first", async () => {
    const harness = client({ listTriggerResults: () => replay(recordedExchange("listTriggerResults", "some")) })
    const results = await harness.triggerResults(ROOT)
    expect(seen.map((entry) => [entry.operationId, entry.path])).toEqual([
      ["listTriggerResults", `/api/v1/sessions/${ROOT}/trigger-results`],
    ])
    expect(results).toHaveLength(4)
    expect(results?.filter((result) => result.sessionId !== ROOT)).toHaveLength(2)
    expect(new Set(results?.map((result) => result.resultId)).size).toBe(4)
    const times = results?.map((result) => Date.parse(result.createdAt)) ?? []
    expect(times.every(Number.isFinite)).toBe(true)
    expect(times).toEqual([...times].sort((first, second) => first - second))
  })

  it("has no results when the engine refuses or answers outside the contract", async () => {
    expect(await client({ listTriggerResults: () => new Response("no", { status: 404 }) }).triggerResults(ROOT)).toBeUndefined()
    expect(await client({ listTriggerResults: () => Response.json({ data: [{ sessionId: ROOT }] }) }).triggerResults(ROOT))
      .toBeUndefined()
  })
})

describe("HarnessClient lessons", () => {
  it("lists the workspace's lessons", async () => {
    const lessons = await client({ listLessons: () => replay(recordedExchange("listLessons", "one")) }).lessons()
    expect(lessons?.map((lesson) => [lesson.id, lesson.status])).toEqual([[LESSON, "kept"]])
  })

  it("keeps, discards and deletes a lesson by id", async () => {
    const harness = client({
      keepLesson: () => replay(recordedExchange("keepLesson", "basic")),
      discardLesson: () => replay(recordedExchange("discardLesson", "basic")),
      deleteLesson: () => replay(recordedExchange("deleteLesson", "basic")),
    })
    expect(await harness.keepLesson(LESSON)).toBe(true)
    expect(await harness.discardLesson(LESSON)).toBe(true)
    expect(await harness.deleteLesson(LESSON)).toBe(true)
    expect(seen.map((entry) => [entry.method, entry.operationId])).toEqual([
      ["POST", "keepLesson"], ["POST", "discardLesson"], ["DELETE", "deleteLesson"],
    ])
  })

  it("refuses a lesson id outside the engine's format without asking the engine", async () => {
    const harness = client({})
    expect(await harness.keepLesson("../sessions")).toBe(false)
    expect(await harness.deleteLesson("lsn_x")).toBe(false)
    expect(seen).toEqual([])
  })

  it("reports a refused decision and clears every lesson", async () => {
    const refused = client({ keepLesson: () => new Response(null, { status: 404 }) })
    expect(await refused.keepLesson(LESSON)).toBe(false)
    const cleared = await client({ clearLessons: () => replay(recordedExchange("clearLessons", "basic")) }).clearLessons()
    expect(cleared).toBe(true)
    expect(seen.at(-1)?.method).toBe("DELETE")
  })
})
