import { describe, it, expect } from "bun:test"
import { reduce, initialState, sendBlocked, visibleQuestion, type ChatState } from "./store"
import { apply, frame, toolBlock } from "./store.test-support"

describe("questions and mode switches", () => {
  const agents = [{ name: "build", isDefault: true }, { name: "plan" }, { name: "spec" }, { name: "harness" }]
  const ready: ChatState = { ...initialState, agents, selectedAgent: "build", activeSessionId: "sn_1" }

  function toolFrame(tool: string, status: string, sessionId = "sn_1") {
    return frame("message.block.changed", { block: toolBlock(tool, status, sessionId) })
  }

  const question = (id: string, sessionId = "sn_1") => ({ id, sessionId, items: [{ text: "Which format?", heading: "", choices: [] }] })
  const plan = [{ id: "write", content: "Write report", status: "in_progress", priority: "high" }]

  it("queues only active chat questions and settles each independently from permission approvals", () => {
    const asked = (id: string, sessionId = "sn_1") => frame("question.requested", { question: question(id, sessionId) })
    let state = apply({ ...ready, awaitingPermission: true }, asked("qn_2"))
    state = apply(state, asked("qn_1"))
    state = apply(state, asked("qn_1"))
    state = apply(state, asked("qn_3", "sn_2"))
    expect(state.questions.map((entry) => entry.id)).toEqual(["qn_1", "qn_2"])
    state = apply(state, frame("question.dismissed", { sessionId: "sn_1", questionId: "qn_1" }))
    expect(state.questions.map((entry) => entry.id)).toEqual(["qn_2"])
    state = apply(state, frame("question.answered", { sessionId: "sn_1", questionId: "qn_2", answers: [["a"]] }))
    expect(state.questions).toEqual([])
    expect(state.awaitingPermission).toBe(true)
  })

  it("hydrates the active chat and ignores stale plan and question snapshots after switching", () => {
    const snapshot = { type: "session.work.loaded", sessionId: "sn_1", plan, questions: [question("qn_1"), question("qn_2", "sn_2")] }
    const opened = apply(ready, snapshot)
    expect(opened.plan).toEqual(plan)
    expect(opened.questions.map((entry) => entry.id)).toEqual(["qn_1"])
    const switched = apply(opened, { type: "session.loaded", activeId: "sn_2", messages: [] })
    expect(apply(switched, snapshot)).toBe(switched)
    expect(switched.plan).toEqual([])
    expect(switched.questions).toEqual([])
    expect(apply(switched, frame("session.plan.changed", { sessionId: "sn_1", items: plan }))).toBe(switched)
    expect(apply(switched, frame("session.plan.changed", { sessionId: "sn_2", items: plan })).plan).toEqual(plan)
  })

  it("shows a sub-agent's question in its root chat and settles it by question id", () => {
    const fromExplore = { ...question("qn_5", "sn_child"), rootSessionId: "sn_1", agent: "explore" }
    const elsewhere = { ...question("qn_6", "sn_other_child"), rootSessionId: "sn_2", agent: "explore" }
    let state = apply(ready, frame("question.requested", { question: fromExplore }))
    state = apply(state, frame("question.requested", { question: elsewhere }))
    expect(state.questions.map((entry) => entry.id)).toEqual(["qn_5"])
    const unrelated = frame("question.answered", { sessionId: "sn_other_child", questionId: "qn_6", answers: [["a"]] })
    expect(apply(state, unrelated)).toBe(state)
    state = apply(state, frame("question.answered", { sessionId: "sn_child", questionId: "qn_5", answers: [["a"]] }))
    expect(state.questions).toEqual([])
    const snapshot = { type: "session.work.loaded", sessionId: "sn_1", plan, questions: [fromExplore, elsewhere] }
    expect(apply(ready, snapshot).questions.map((entry) => entry.id)).toEqual(["qn_5"])
  })

  it("keeps the message box usable while only a background sub-agent's question waits", () => {
    const fromExplore = { ...question("qn_1", "sn_child"), rootSessionId: "sn_1", agent: "explore" }
    const background = apply(ready, frame("question.requested", { question: fromExplore }))
    expect(background.questions.map((entry) => entry.id)).toEqual(["qn_1"])
    expect(sendBlocked(background)).toBe(false)
    expect(reduce(background, { kind: "submit" }).streaming).toBe(true)
    const own = apply(background, frame("question.requested", { question: question("qn_2") }))
    expect(sendBlocked(own)).toBe(true)
    expect(reduce(own, { kind: "submit" })).toBe(own)
  })

  it("shows the chat's own question before an earlier sub-agent question and replies to the shown one", () => {
    const fromExplore = { ...question("qn_1", "sn_child"), rootSessionId: "sn_1", agent: "explore" }
    let state = apply(ready, frame("question.requested", { question: fromExplore }))
    expect(visibleQuestion(state)?.id).toBe("qn_1")
    state = apply(state, frame("question.requested", { question: question("qn_2") }))
    expect(visibleQuestion(state)?.id).toBe("qn_2")
    expect(reduce(state, { kind: "questionReply", questionId: "qn_1" })).toBe(state)
    expect(reduce(state, { kind: "questionReply", questionId: "qn_2" }).questionReply?.id).toBe("qn_2")
  })

  it("keeps a question after reply failure and removes it after a successful retry", () => {
    const requested = apply(ready, frame("question.requested", { question: question("qn_1") }))
    const sending = reduce(requested, { kind: "questionReply", questionId: "qn_1" })
    const outcome = { type: "session.question.reply.finished", sessionId: "sn_1", questionId: "qn_1" }
    const failed = apply(sending, { ...outcome, success: false })
    expect(failed.questionReply?.phase).toBe("retry")
    expect(failed.questions).toEqual(requested.questions)
    const retry = reduce(failed, { kind: "questionReply", questionId: "qn_1" })
    expect(retry.questionReply?.phase).toBe("pending")
    const settled = apply(retry, { ...outcome, success: true })
    expect(settled.questionReply).toBeUndefined()
    expect(settled.questions).toEqual([])
  })

  it("a succeeded enter tool selects its agent and the exit tool returns to the console default", () => {
    for (const [enter, exit, agent] of [
      ["plan_enter", "plan_exit", "plan"],
      ["spec_enter", "spec_exit", "spec"],
      ["harness_enter", "harness_exit", "harness"],
    ] as const) {
      const entered = apply(ready, toolFrame(enter, "succeeded"))
      expect(entered.selectedAgent).toBe(agent)
      expect(apply(entered, toolFrame(exit, "succeeded")).selectedAgent).toBe("build")
    }
  })

  it("a running, foreign-session or unknown-agent switch leaves the selection alone", () => {
    expect(apply(ready, toolFrame("plan_enter", "running")).selectedAgent).toBe("build")
    expect(apply(ready, toolFrame("plan_enter", "succeeded", "sn_other")).selectedAgent).toBe("build")
    const noHarness = { ...ready, agents: [{ name: "build" }] }
    expect(apply(noHarness, toolFrame("harness_enter", "succeeded")).selectedAgent).toBe("build")
  })
})
