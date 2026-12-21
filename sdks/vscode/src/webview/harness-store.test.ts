import { describe, expect, it } from "bun:test"
import { parseHostMessage, type HostToWebviewMessage } from "../panel/protocol"
import { initialState, reduce, type Action, type ChatState } from "./store"
import { MAX_TRIGGER_RESULTS, improveOffered, improvementShown, mainChatReturn, ownCost } from "./harness-store"
import { resultsAfter } from "./trigger-results"
import tree from "../../../../packages/sdk/contract/v1/fixtures/SubAgentRunList.tree.json"
import sessionUsage from "../../../../packages/sdk/contract/v1/fixtures/AgentSession.usage.json"
import triggerRan from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.harness.trigger.ran.json"
import progress from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.improvement.progress.json"
import lessons from "../../../../packages/sdk/contract/v1/fixtures/HarnessLessonList.one.json"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"
const OTHER = "sn_01jcz8k3m5n6p7q8r9s0t00099"
const LESSON = lessons.data[0].id
const pending = { ...lessons.data[0], status: "pending" }

function host(state: ChatState, message: unknown): ChatState {
  const parsed = parseHostMessage(message)
  if (!parsed) throw new Error(`host message does not parse: ${JSON.stringify(message).slice(0, 200)}`)
  return reduce(state, { kind: "host", message: parsed })
}

function event(state: ChatState, name: string, data: unknown, receivedAt?: number): ChatState {
  const parsed = parseHostMessage({ type: "engine.event.received", frame: { event: name, workspace: null, data } })
  if (!parsed) throw new Error(`event ${name} does not parse`)
  return reduce(state, { kind: "host", message: parsed, receivedAt })
}

const act = (state: ChatState, action: Action) => reduce(state, action)
const open: ChatState = { ...initialState, activeSessionId: ROOT, selectedAgent: "build", agents: [{ name: "build" }] }
const loadedTree = (state: ChatState, sessionId = ROOT): HostToWebviewMessage =>
  ({ type: "session.agents.loaded", sessionId, runs: tree.data, usage: sessionUsage.usage }) as never

describe("sub-agent tree and cost", () => {
  it("keeps the open session's tree and cost and ignores another session's", () => {
    const state = host(open, loadedTree(open))
    expect(state.subAgents.map((run) => run.sessionId)).toHaveLength(3)
    expect(ownCost(state)?.subtree.costUsd).toBe(sessionUsage.usage.subtree.costUsd)
    expect(host(open, loadedTree(open, OTHER))).toBe(open)
  })

  it("keeps the last tree when only the cost loaded, and the cost updates from session events", () => {
    const state = host(open, loadedTree(open))
    const costOnly = host(state, { type: "session.agents.loaded", sessionId: ROOT, usage: null })
    expect(costOnly.subAgents).toHaveLength(3)
    expect(ownCost(costOnly)).toBeUndefined()
    const changed = event(costOnly, "session.changed", { session: sessionUsage })
    expect(ownCost(changed)?.own.costUsd).toBe(sessionUsage.usage.own.costUsd)
  })

  it("forgets the tree, results and loop when another session opens, and offers the way back after a jump", () => {
    let state = host(open, loadedTree(open))
    state = event(state, triggerRan.event, triggerRan.data)
    state = act(state, { kind: "openSubAgent", sessionId: CHILD })
    state = host(state, { type: "session.loaded", activeId: CHILD, messages: [] })
    expect(state.subAgents).toEqual([])
    expect(state.triggerResults).toEqual([])
    expect(state.returnSessionId).toBe(ROOT)
    state = host(state, { type: "session.loaded", activeId: ROOT, messages: [] })
    expect(state.returnSessionId).toBeUndefined()
    expect(act(open, { kind: "openSubAgent", sessionId: CHILD }).returnSessionId).toBe(ROOT)
    expect(host({ ...open, returnSessionId: ROOT }, { type: "session.reset" }).returnSessionId).toBeUndefined()
  })
})

describe("the open sub-agent session", () => {
  const NESTED = "sn_01jcz8k3m5n6p7q8r9s0t00003"
  const listed: ChatState = { ...open, sessions: [{ id: ROOT, title: "Fix the login redirect" }] }

  it("names a sub-agent opened from the tree before the engine answers, and keeps it once it opens", () => {
    let state = host(listed, loadedTree(listed))
    state = act(state, { kind: "openSubAgent", sessionId: CHILD })
    expect(state.openedSession).toEqual({
      id: CHILD, title: "Fix the parser (@general subagent)", parentId: ROOT, parentTitle: "Fix the login redirect",
    })
    state = host(state, { type: "session.loaded", activeId: CHILD, messages: [] })
    expect(state.openedSession?.id).toBe(CHILD)
    const nested = act(host(listed, loadedTree(listed)), { kind: "openSubAgent", sessionId: NESTED })
    expect(nested.openedSession).toEqual({
      id: NESTED, title: "Find the callers (@explore subagent)", parentId: CHILD, parentTitle: "Fix the parser (@general subagent)",
    })
  })

  it("takes the engine's title and parent and forgets them when another session opens", () => {
    const opened = { id: CHILD, title: "Explore", parentId: ROOT, parentTitle: "Fix it" }
    let state = host({ ...listed, activeSessionId: CHILD }, { type: "session.agents.loaded", sessionId: CHILD, opened })
    expect(state.openedSession).toEqual(opened)
    state = event(state, "session.changed", { session: { ...sessionUsage, id: CHILD, title: "Explore the parser", parentId: ROOT } })
    expect(state.openedSession).toEqual({ ...opened, title: "Explore the parser" })
    state = host(state, { type: "session.loaded", activeId: ROOT, messages: [] })
    expect(state.openedSession).toBeUndefined()
    const other = host(listed, { type: "session.agents.loaded", sessionId: OTHER, opened: { ...opened, id: OTHER } })
    expect(other.openedSession).toBeUndefined()
  })

  it("leaves the way back to the parent to the header and keeps the card's way back to a farther main chat", () => {
    const tree = host(listed, loadedTree(listed))
    const child = host(act(tree, { kind: "openSubAgent", sessionId: CHILD }), { type: "session.loaded", activeId: CHILD, messages: [] })
    expect(child.returnSessionId).toBe(ROOT)
    expect(mainChatReturn(child)).toBeUndefined()
    const nested = host(act(tree, { kind: "openSubAgent", sessionId: NESTED }), { type: "session.loaded", activeId: NESTED, messages: [] })
    expect(mainChatReturn(nested)).toBe(ROOT)
    expect(mainChatReturn({ ...open, returnSessionId: ROOT })).toBe(ROOT)
  })
})

describe("trigger results", () => {
  const resultId = (index: number) => `tr_01jcz8k3m5n6p7q8r9s0t${String(index).padStart(5, "0")}`

  it("adds a result of the open session or its sub-agents after the latest message", () => {
    const withMessage: ChatState = { ...open, messages: [{ id: "mg_1", order: 0, role: "assistant", parts: [] }] }
    const state = event(withMessage, triggerRan.event, triggerRan.data)
    expect(state.triggerResults).toEqual([
      expect.objectContaining({ afterMessageId: "mg_1", name: "run-tests", outcome: "failed", exitCode: 1, event: "check_failed" }),
    ])
    const own = event(state, triggerRan.event, {
      ...triggerRan.data, resultId: resultId(2), sessionId: ROOT, rootSessionId: undefined, outcome: "passed", exitCode: undefined,
    })
    expect(own.triggerResults.map((result) => result.outcome)).toEqual(["failed", "passed"])
  })

  it("ignores another conversation's results and keeps at most the engine's two hundred", () => {
    expect(MAX_TRIGGER_RESULTS).toBe(200)
    expect(event(open, triggerRan.event, { ...triggerRan.data, sessionId: OTHER, rootSessionId: OTHER })).toBe(open)
    let state = open
    for (let index = 0; index < 210; index++) state = event(state, triggerRan.event, { ...triggerRan.data, resultId: resultId(index) })
    expect(state.triggerResults).toHaveLength(MAX_TRIGGER_RESULTS)
    expect(state.triggerResults[0].resultId).toBe(resultId(10))
  })
})

describe("earlier trigger results", () => {
  const MG_1 = "mg_01jcz8k3m5n6p7q8r9s0t00011"
  const MG_2 = "mg_01jcz8k3m5n6p7q8r9s0t00012"
  const time = (seconds: number) => new Date(Date.UTC(2026, 11, 18, 1, 0, seconds)).toISOString()
  const messages = [
    { id: MG_1, order: 0, role: "user" as const, parts: [], createdAt: Date.parse(time(1)) },
    { id: MG_2, order: 1, role: "assistant" as const, parts: [], createdAt: Date.parse(time(2)) },
  ]
  const chat: ChatState = { ...open, messages }
  const recorded = (index: number, patch: Record<string, unknown> = {}) => ({
    resultId: `tr_01jcz8k3m5n6p7q8r9s0t${String(index).padStart(5, "0")}`,
    sessionId: ROOT, event: "before_finish", action: "run_script", name: `check-${index}`, outcome: "passed",
    createdAt: time(3), ...patch,
  })
  const loaded = (results: unknown[], sessionId = ROOT) => ({ type: "trigger.results.loaded", sessionId, results })

  it("places earlier results once the transcript arrives after them", () => {
    const early = host({ ...open, messages: [] }, loaded([recorded(1)]))
    const groups = resultsAfter(early.triggerResults, messages)
    expect(groups.get(MG_2)?.map((result) => result.name)).toEqual(["check-1"])
  })

  it("ignores a list for a chat that is no longer open", () => {
    expect(host(chat, loaded([recorded(1)], OTHER))).toBe(chat)
  })

  it("keeps the newest two hundred, oldest first", () => {
    const many = Array.from({ length: 200 }, (_, index) => recorded(index, { createdAt: time(10 + (index % 40)) }))
    let state = host(chat, loaded(many))
    for (let index = 0; index < 30; index++) {
      state = event(state, triggerRan.event, { ...triggerRan.data, resultId: recorded(500 + index).resultId, name: `live-${index}` })
    }
    expect(state.triggerResults).toHaveLength(200)
    expect(state.triggerResults.at(-1)?.name).toBe("live-29")
    const times = state.triggerResults.filter((result) => result.name.startsWith("check-")).map((result) => result.at ?? 0)
    expect(times).toEqual([...times].sort((first, second) => first - second))
  })
})

describe("improvement loop", () => {
  it("says plainly when the engine refuses the loop for this chat and keeps offering it, since the reason may pass", () => {
    const offered: ChatState = { ...open, agents: [{ name: "build", improvementOffered: true }] }
    const improving = act(offered, { kind: "improve" })
    expect(improving.streaming).toBe(true)
    const refused = host(improving, { type: "panel.operation.failed", code: "improvement_unavailable" })
    expect(refused.streaming).toBe(false)
    expect(refused.error).toContain("not offered")
    expect(improveOffered(refused)).toBe(true)
    expect(improveOffered(open)).toBe(false)
  })

  it("hides Improve in a sub-agent session and while the open chat's loop runs, and shows it again after", () => {
    const offered: ChatState = { ...open, agents: [{ name: "build", improvementOffered: true }] }
    expect(improveOffered(offered)).toBe(true)
    const child = { id: CHILD, title: "Explore", parentId: ROOT }
    const inChild = host({ ...offered, activeSessionId: CHILD }, { type: "session.agents.loaded", sessionId: CHILD, opened: child })
    expect(improveOffered(inChild)).toBe(false)
    const running = event(offered, progress.event, { ...progress.data, sessionId: ROOT })
    expect(improveOffered(running)).toBe(false)
    const elsewhere = event(offered, progress.event, { ...progress.data, sessionId: OTHER })
    expect(improveOffered(elsewhere)).toBe(true)
    expect(improveOffered(event(running, progress.event, { ...progress.data, sessionId: ROOT, phase: "finished" }))).toBe(true)
  })

  it("follows the open session's loop progress and its pending lesson", () => {
    let state = event(open, progress.event, progress.data)
    expect(improvementShown(state)?.phase).toBe("probing")
    expect(event(open, progress.event, { ...progress.data, sessionId: OTHER })).toBe(open)
    state = event(state, progress.event, { ...progress.data, phase: "finished", pendingLesson: pending })
    expect(improvementShown(state)?.pendingLesson?.id).toBe(LESSON)
    state = act(state, { kind: "decideLesson", lessonId: LESSON })
    expect(state.lessonDecision).toEqual({ id: LESSON, phase: "pending" })
    const failed = host(state, { type: "lesson.decision.finished", lessonId: LESSON, decision: "keep", success: false })
    expect(failed.lessonDecision).toEqual({ id: LESSON, phase: "retry" })
    const kept = host(state, { type: "lesson.decision.finished", lessonId: LESSON, decision: "keep", success: true })
    expect(kept.lessonDecision).toBeUndefined()
    expect(improvementShown(kept)?.pendingLesson).toBeUndefined()
    expect(improvementShown(act(kept, { kind: "dismissImprovement" }))).toBeUndefined()
  })
})

describe("lessons list", () => {
  it("opens, loads, and asks before clearing", () => {
    let state = act(open, { kind: "toggleLessons" })
    expect(state.lessonsOpen).toBe(true)
    state = host(state, { type: "lessons.loaded", lessons: lessons.data })
    expect(state.lessons?.map((lesson) => lesson.id)).toEqual([LESSON])
    state = act(state, { kind: "askClearLessons" })
    expect(state.confirmingClear).toBe(true)
    expect(act(state, { kind: "cancelClearLessons" }).confirmingClear).toBe(false)
    const closed = act(state, { kind: "toggleLessons" })
    expect(closed.lessonsOpen).toBe(false)
    expect(closed.confirmingClear).toBe(false)
  })
})
