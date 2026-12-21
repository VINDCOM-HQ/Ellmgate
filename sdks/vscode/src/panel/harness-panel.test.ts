import { describe, expect, it } from "bun:test"
import { EngineRefusalError } from "./engine-v1"
import { HarnessPanel, type HarnessBridge } from "./harness-panel"
import type { HostToWebviewMessage } from "./protocol"
import type { EngineRequestInit, EngineResponse } from "../session-export/client"
import { recordedExchange } from "./engine-exchanges.test-support"
import childFixture from "../../../../packages/sdk/contract/v1/fixtures/AgentSession.child.json"

const LESSON = "lsn_0123456789abcdef"
const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"

type Answer = (pathname: string, init: EngineRequestInit) => EngineResponse | Promise<EngineResponse>

const ok = (body?: unknown, status = 200): EngineResponse => ({ status, ok: status < 300, json: async () => body })

type Schedule = (run: () => void, delayMs: number) => () => void

function panel(
  answer: Answer,
  start: HarnessBridge["startImprovement"] = async () => undefined,
  schedule: Schedule = () => () => undefined,
) {
  const posted: HostToWebviewMessage[] = []
  const calls: string[] = []
  const bridge: HarnessBridge = {
    startImprovement: start,
    engineRequest: async (pathname, init) => {
      calls.push(`${init.method} ${pathname}`)
      return answer(pathname, init)
    },
  }
  const harness = new HarnessPanel({
    bridge: () => bridge,
    post: (message) => posted.push(message),
    focused: () => true,
    notify: () => undefined,
    schedule,
  })
  return { harness, posted, calls }
}

const lessonList = recordedExchange("listLessons", "one").response.body

describe("HarnessPanel improvement", () => {
  it("tells the webview in plain words when the persona does not offer the loop", async () => {
    const refused = async () => {
      throw new EngineRefusalError(409, "improvement_unavailable", "not available")
    }
    const { harness, posted } = panel(() => ok(), refused)
    await harness.startImprovement({ startImprovement: refused, engineRequest: async () => ok() }, {
      type: "improvement.start", text: "Fix it", context: [], attachments: [],
    })
    expect(posted).toEqual([{ type: "panel.operation.failed", code: "improvement_unavailable" }])
  })

  it("lets every other failure reach the panel's own refusal handling", async () => {
    const failing = async () => {
      throw new EngineRefusalError(409, "policy_hold", "held")
    }
    const { harness } = panel(() => ok())
    const outcome = harness.startImprovement({ startImprovement: failing, engineRequest: async () => ok() }, {
      type: "improvement.start", text: "Fix it", context: [], attachments: [],
    })
    await expect(outcome).rejects.toBeInstanceOf(EngineRefusalError)
  })
})

describe("HarnessPanel lessons", () => {
  it("keeps or discards the pending lesson and reports the outcome", async () => {
    const { harness, posted, calls } = panel((pathname) =>
      pathname.endsWith("/confirmation") ? ok(recordedExchange("keepLesson", "basic").response.body) : ok(undefined, 404),
    )
    await harness.handle({ type: "lesson.decide", lessonId: LESSON, decision: "keep" })
    await harness.handle({ type: "lesson.decide", lessonId: LESSON, decision: "discard" })
    expect(calls).toEqual([`POST /lessons/${LESSON}/confirmation`, `POST /lessons/${LESSON}/dismissal`])
    expect(posted).toEqual([
      { type: "lesson.decision.finished", lessonId: LESSON, decision: "keep", success: true },
      { type: "lesson.decision.finished", lessonId: LESSON, decision: "discard", success: false },
    ])
  })

  it("lists, deletes and clears lessons, sending the fresh list after each change", async () => {
    const { harness, posted, calls } = panel((pathname, init) => {
      if (init.method === "GET") return ok(lessonList)
      return pathname === "/lessons" ? ok({ data: { removedCount: 1 } }) : ok(undefined, 204)
    })
    await harness.handle({ type: "lessons.load" })
    await harness.handle({ type: "lesson.delete", lessonId: LESSON })
    await harness.handle({ type: "lessons.clear" })
    expect(calls).toEqual(["GET /lessons", `DELETE /lessons/${LESSON}`, "GET /lessons", "DELETE /lessons", "GET /lessons"])
    expect(posted.map((message) => message.type)).toEqual(["lessons.loaded", "lessons.loaded", "lessons.loaded"])
  })

  it("says so when a lesson change or the list fails", async () => {
    const { harness, posted } = panel(() => ok(undefined, 500))
    await harness.handle({ type: "lesson.delete", lessonId: LESSON })
    expect(posted).toEqual([
      { type: "panel.operation.failed", code: "lessons_failed" },
      { type: "panel.operation.failed", code: "lessons_failed" },
    ])
  })
})

describe("HarnessPanel sub-agents", () => {
  it("loads the open session's tree and cost together", async () => {
    const tree = recordedExchange("listSubAgents", "tree").response.body
    const session = recordedExchange("getSession", "usage").response.body
    const { harness, posted } = panel((pathname) => ok(pathname.endsWith("/sub-agents") ? tree : session))
    harness.open(ROOT)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const loaded = posted.find((message) => message.type === "session.agents.loaded")
    expect(loaded?.type === "session.agents.loaded" && loaded.runs?.length).toBe(3)
    expect(loaded?.type === "session.agents.loaded" && loaded.usage?.subtree.costUsd).toBe(0.07)
    harness.dispose()
  })

  it("names the open session and, for a sub-agent, its parent", async () => {
    const child = "sn_01jcz8k3m5n6p7q8r9s0t00002"
    const childSession = { data: childFixture }
    const rootSession = recordedExchange("getSession", "basic").response.body
    const { harness, posted, calls } = panel((pathname) => {
      if (pathname.endsWith("/sub-agents")) return ok({ data: [] })
      return ok(pathname.endsWith(child) ? childSession : rootSession)
    })
    harness.open(child)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const loaded = posted.find((message) => message.type === "session.agents.loaded")
    expect(loaded?.type === "session.agents.loaded" && loaded.opened).toEqual({
      id: child, title: "Explore the auth module", parentId: ROOT, parentTitle: "Fix the login redirect",
    })
    expect(calls.filter((call) => /^GET \/sessions\/sn_[0-9a-z]+$/.test(call))).toEqual([
      `GET /sessions/${child}`, `GET /sessions/${ROOT}`,
    ])
    harness.dispose()
  })

  it("asks for a parent's title once, keeps it across tree refreshes and takes a rename from the parent's event", async () => {
    const child = "sn_01jcz8k3m5n6p7q8r9s0t00002"
    const childSession = { data: childFixture }
    const rootSession = recordedExchange("getSession", "basic").response.body
    const now: Schedule = (run) => {
      const timer = setTimeout(run, 0)
      return () => clearTimeout(timer)
    }
    const { harness, posted, calls } = panel((pathname) => {
      if (pathname.endsWith("/sub-agents")) return ok({ data: [] })
      if (pathname.endsWith("/trigger-results")) return ok({ data: [] })
      return ok(pathname.endsWith(child) ? childSession : rootSession)
    }, undefined, now)
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    harness.open(child)
    await settle()
    await settle()
    harness.refresh()
    await settle()
    await settle()
    await settle()
    const renamed = { ...rootSession.data, title: "Fix the login redirect for SSO" }
    harness.onFrame({ event: "session.changed", workspace: null, data: { session: renamed } } as never, child)
    harness.refresh()
    await settle()
    await settle()
    await settle()
    const parentTitles = posted.flatMap((message) =>
      message.type === "session.agents.loaded" && message.opened ? [message.opened.parentTitle] : [])
    expect(parentTitles).toEqual(["Fix the login redirect", "Fix the login redirect", "Fix the login redirect for SSO"])
    expect(calls.filter((call) => call === `GET /sessions/${ROOT}`)).toHaveLength(1)
    expect(calls.filter((call) => call === `GET /sessions/${child}`)).toHaveLength(3)
    harness.dispose()
  })

  it("names a top-level session without asking for a parent", async () => {
    const rootSession = recordedExchange("getSession", "basic").response.body
    const { harness, posted, calls } = panel((pathname) => ok(pathname.endsWith("/sub-agents") ? { data: [] } : rootSession))
    harness.open(ROOT)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const loaded = posted.find((message) => message.type === "session.agents.loaded")
    expect(loaded?.type === "session.agents.loaded" && loaded.opened).toEqual({ id: ROOT, title: "Fix the login redirect" })
    expect(calls.filter((call) => call === `GET /sessions/${ROOT}`)).toHaveLength(1)
    harness.dispose()
  })
})

describe("HarnessPanel earlier trigger results", () => {
  const child = "sn_01jcz8k3m5n6p7q8r9s0t00002"
  const result = {
    resultId: "tr_01jcz8k3m5n6p7q8r9s0t00101", sessionId: ROOT, event: "before_finish", action: "run_script", name: "lint",
    outcome: "passed", createdAt: "2026-12-18T01:30:00.000Z",
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it("loads them when a chat opens and again after a reconnect", async () => {
    const { harness, posted, calls } = panel((pathname) => ok({ data: pathname.endsWith("/trigger-results") ? [result] : [] }))
    harness.open(ROOT)
    await settle()
    harness.refresh()
    await settle()
    expect(calls.filter((call) => call.endsWith("/trigger-results"))).toEqual([
      `GET /sessions/${ROOT}/trigger-results`, `GET /sessions/${ROOT}/trigger-results`,
    ])
    expect(posted.filter((message) => message.type === "trigger.results.loaded")).toEqual([
      { type: "trigger.results.loaded", sessionId: ROOT, results: [result] },
      { type: "trigger.results.loaded", sessionId: ROOT, results: [result] },
    ])
    harness.dispose()
  })

  it("drops an answer for a chat that is no longer open and posts nothing when the engine refuses", async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { harness, posted } = panel(async (pathname) => {
      if (!pathname.endsWith("/trigger-results")) return ok({ data: [] })
      if (pathname.includes(ROOT)) await gate
      return pathname.includes(ROOT) ? ok({ data: [result] }) : ok(undefined, 404)
    })
    harness.open(ROOT)
    harness.open(child)
    release()
    await settle()
    await settle()
    expect(posted.filter((message) => message.type === "trigger.results.loaded")).toEqual([])
    harness.dispose()
  })
})
