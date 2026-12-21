import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { h, render } from "preact"
import { act } from "preact/test-utils"
import { zHarnessLessonList, zImprovementProgressEvent, zSubAgentRunList, zAgentSession } from "@ellmgate-ai/sdk/engine-zod"
import tree from "../../../../packages/sdk/contract/v1/fixtures/SubAgentRunList.tree.json"
import sessionUsage from "../../../../packages/sdk/contract/v1/fixtures/AgentSession.usage.json"
import progressFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.improvement.progress.json"
import lessonList from "../../../../packages/sdk/contract/v1/fixtures/HarnessLessonList.one.json"
import triggerFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.harness.trigger.ran.json"
import { SubAgentTree, treeRows } from "./sub-agent-tree"
import { CostChip } from "./cost-view"
import { TriggerResults, resultsAfter } from "./trigger-results"
import { ImprovementCard } from "./improvement-view"
import { LessonsPanel } from "./lessons-view"
import { Composer, type ComposerProps } from "./composer"
import { Transcript } from "./message-view"
import { initialState, type ChatState } from "./store"
import { costText, phaseText, triggerResultText } from "./harness-text"
import type { TriggerResultView } from "./harness-store"

beforeAll(() => GlobalRegistrator.register())
afterEach(() => render(null, document.body))
afterAll(async () => {
  render(null, document.body)
  await GlobalRegistrator.unregister()
})

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const runs = zSubAgentRunList.parse(tree).data
const usage = zAgentSession.parse(sessionUsage).usage
const progress = zImprovementProgressEvent.parse(progressFrame.data)
const lessons = zHarnessLessonList.parse(lessonList).data
const noop = () => undefined
const mount = (node: ReturnType<typeof h>) => act(() => render(node, document.body))
const buttons = () => [...document.querySelectorAll("button")]
const button = (text: string) => buttons().find((entry) => entry.textContent === text)

describe("SubAgentTree", () => {
  it("nests children under their parents and names attempts by number", () => {
    expect(treeRows(runs).map((row) => row.depth)).toEqual([0, 1, 0])
    const opened: string[] = []
    mount(h(SubAgentTree, { runs, disabled: false, onOpen: (id: string) => opened.push(id), onReturn: noop }))
    expect(document.querySelector("summary")?.textContent).toContain("1 waiting on you · 1 queued")
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".eg-subagent")]
    expect(rows.map((row) => row.querySelector(".eg-subagent-name")?.textContent)).toEqual([
      "general", "explore", "Improvement attempt 1",
    ])
    expect(rows[0].textContent).toContain("Waiting on you")
    expect(rows[0].querySelector(".eg-subagent-scope")?.textContent).toBe("src/parser/**")
    expect(rows[0].textContent).toContain("$0.02")
    expect(rows[0].getAttribute("aria-label")).toContain("Open general")
    act(() => rows[1].click())
    expect(opened).toEqual([runs[1].sessionId])
  })

  it("offers the way back to the main chat after a jump, and nothing for an empty tree", () => {
    const back: string[] = []
    mount(h(SubAgentTree, { runs: [], returnTo: ROOT, disabled: false, onOpen: noop, onReturn: (id: string) => back.push(id) }))
    act(() => button("Back to the main chat")?.click())
    expect(back).toEqual([ROOT])
    mount(h(SubAgentTree, { runs: [], disabled: false, onOpen: noop, onReturn: noop }))
    expect(document.body.textContent).toBe("")
  })
})

describe("CostChip", () => {
  it("shows the tree's cost and opens the own and per-agent breakdown", () => {
    mount(h(CostChip, { usage }))
    const chip = document.querySelector("summary")
    expect(chip?.textContent).toBe("$0.07")
    expect(chip?.getAttribute("aria-label")).toBe("Session cost $0.07")
    expect(document.querySelector(".eg-cost-totals")?.textContent).toContain("This chat$0.05")
    expect([...document.querySelectorAll(".eg-cost-personas th")].map((cell) => cell.textContent)).toEqual([
      "build", "general", "explore",
    ])
  })

  it("rounds small costs honestly", () => {
    expect(costText(0)).toBe("$0.00")
    expect(costText(0.004)).toBe("<$0.01")
    expect(costText(1.235)).toBe("$1.24")
  })
})

describe("TriggerResults", () => {
  const failed: TriggerResultView = { ...zImprovementLess(triggerFrame.data), resultId: "tr_t1", afterMessageId: "mg_1" }

  function zImprovementLess(data: typeof triggerFrame.data) {
    return { ...data, event: "check_failed" as const, action: "run_script" as const, outcome: "failed" as const }
  }

  it("says what ran, how it ended and when, without script content", () => {
    expect(triggerResultText(failed, ROOT)).toBe("Harness check `run-tests` failed (exit 1) · after a check failed in a sub-agent")
    const review = { ...failed, action: "delegate_check" as const, outcome: "delegated" as const, name: "code-review", sessionId: ROOT }
    expect(triggerResultText(review, ROOT)).toBe("Review by `code-review` started a review · after a check failed")
    mount(h(TriggerResults, { results: [failed], openSessionId: ROOT }))
    const item = document.querySelector(".eg-trigger-result")
    expect(item?.getAttribute("data-tone")).toBe("error")
    expect(item?.querySelector("code")?.textContent).toBe("run-tests")
  })

  it("groups results after the message they followed, by time when that message is not loaded, and never at the end", () => {
    const messages = [{ id: "mg_1", createdAt: 1_000 }, { id: "mg_2", createdAt: 3_000 }]
    const groups = resultsAfter([
      failed,
      { ...failed, resultId: "tr_t2", afterMessageId: "mg_gone", at: 3_500 },
      { ...failed, resultId: "tr_t3", afterMessageId: "mg_gone", at: 500 },
      { ...failed, resultId: "tr_t4", afterMessageId: "mg_gone" },
    ], messages)
    expect(groups.get("mg_1")?.map((result) => result.resultId)).toEqual(["tr_t1"])
    expect(groups.get("mg_2")?.map((result) => result.resultId)).toEqual(["tr_t2"])
    expect([...groups.keys()]).toEqual(["mg_1", "mg_2"])
  })

  it("draws no list after the last message for results it cannot place", () => {
    mount(h(Transcript, {
      messages: [{ id: "mg_1", order: 0, role: "assistant", parts: [] }],
      streaming: false,
      triggerResults: [{ ...failed, afterMessageId: "mg_gone" }],
      openSessionId: ROOT,
    }))
    expect(document.querySelectorAll(".eg-trigger-result")).toHaveLength(0)
  })
})

describe("ImprovementCard", () => {
  it("names the base phase the way it names index 0", () => {
    expect(phaseText("base")).toBe("Base attempt")
  })

  it("shows the phase, each attempt with its status and cost, and spend against the ceiling", () => {
    mount(h(ImprovementCard, { loop: progress, disabled: false, onDecide: noop, onDismiss: noop }))
    expect(document.querySelector("h2")?.textContent).toBe("Improving the answer")
    expect(document.body.textContent).toContain("Trying approaches")
    const meter = document.querySelector('[role="meter"]')
    expect(meter?.getAttribute("aria-valuetext")).toBe("$0.17 of $2.00")
    expect([...document.querySelectorAll(".eg-probe-list li")].map((row) => row.textContent)).toEqual([
      "Improvement base attemptFinished$0.12", "Improvement attempt 1Running$0.04",
    ])
    expect(button("Close")).toBeUndefined()
  })

  it("asks to keep or discard the pending lesson and closes only when nothing waits", () => {
    const decided: string[] = []
    const lesson = { ...lessons[0], status: "pending" as const }
    const finished = { ...progress, phase: "finished" as const, pendingLesson: lesson }
    mount(h(ImprovementCard, {
      loop: finished, disabled: false, onDismiss: noop, onDecide: (id: string, decision: string) => decided.push(`${id}:${decision}`),
    }))
    expect(document.querySelector(".eg-lesson-note")?.textContent).toBe(lesson.note)
    act(() => button("Keep lesson")?.click())
    act(() => button("Discard")?.click())
    expect(decided).toEqual([`${lesson.id}:keep`, `${lesson.id}:discard`])
    mount(h(ImprovementCard, {
      loop: finished, decision: { id: lesson.id, phase: "retry" }, disabled: false, onDecide: noop, onDismiss: noop,
    }))
    expect(document.body.textContent).toContain("Could not save your choice")
    mount(h(ImprovementCard, { loop: { ...finished, pendingLesson: undefined }, disabled: false, onDecide: noop, onDismiss: noop }))
    expect(document.querySelector('[aria-label="Close"]')).not.toBeNull()
  })
})

describe("LessonsPanel", () => {
  it("lists lessons with delete and asks before clearing them all", () => {
    const calls: string[] = []
    const props = {
      lessons, confirming: false, disabled: false, onClose: noop,
      onDelete: (id: string) => calls.push(`delete:${id}`),
      onAskClear: () => calls.push("ask"), onCancelClear: noop, onClear: () => calls.push("clear"),
    }
    mount(h(LessonsPanel, props))
    expect(document.querySelector(".eg-lesson-note")?.textContent).toBe(lessons[0].note)
    expect(document.querySelector(".eg-lesson .eg-work-meta")?.textContent).toBe("build · Kept · 1 helped · 0 did not")
    act(() => button("Delete")?.click())
    act(() => button("Clear all")?.click())
    mount(h(LessonsPanel, { ...props, confirming: true }))
    expect(document.body.textContent).toContain("Delete every lesson in this workspace?")
    act(() => document.querySelector<HTMLButtonElement>(".eg-btn--danger")?.click())
    expect(calls).toEqual([`delete:${lessons[0].id}`, "ask", "clear"])
    mount(h(LessonsPanel, { ...props, lessons: [] }))
    expect(document.body.textContent).toContain("No lessons yet.")
  })
})

describe("Improve action", () => {
  const base: Omit<ComposerProps, "state"> = {
    input: "Fix the parser", isShellMode: false, showJump: false, onJump: noop, onInput: noop, onKeyDown: noop,
    onSend: noop, onImprove: noop, onStop: noop, onRemoveContext: noop, onSelectAgent: noop, onAttach: noop,
    onRemoveAttachment: noop, onDropFiles: noop,
  }
  const ready: ChatState = {
    ...initialState,
    agents: [{ name: "build", improvementOffered: true }, { name: "plan" }],
    selectedAgent: "build",
  }

  it("sits beside Send only for an agent whose persona offers the loop, never in shell mode or while streaming", () => {
    let improved = 0
    mount(h(Composer, { ...base, state: ready, onImprove: () => { improved += 1 } }))
    act(() => button("Improve")?.click())
    expect(improved).toBe(1)
    mount(h(Composer, { ...base, state: { ...ready, selectedAgent: "plan" } }))
    expect(button("Improve")).toBeUndefined()
    mount(h(Composer, { ...base, state: { ...ready, agents: [{ name: "build" }] } }))
    expect(button("Improve")).toBeUndefined()
    mount(h(Composer, { ...base, isShellMode: true, state: ready }))
    expect(button("Improve")).toBeUndefined()
    mount(h(Composer, { ...base, state: { ...ready, streaming: true } }))
    expect(button("Improve")).toBeUndefined()
    mount(h(Composer, { ...base, input: "", state: ready }))
    expect(button("Improve")?.disabled).toBe(true)
  })

  it("is not offered in an open sub-agent session or while the chat's loop runs, and is again once it finishes", () => {
    const child = "sn_01jcz8k3m5n6p7q8r9s0t00002"
    const subAgent = { ...ready, activeSessionId: child, openedSession: { id: child, title: "Explore", parentId: ROOT } }
    mount(h(Composer, { ...base, state: subAgent }))
    expect(button("Improve")).toBeUndefined()
    const running = { ...ready, activeSessionId: progress.sessionId, improvement: progress }
    mount(h(Composer, { ...base, state: running }))
    expect(button("Improve")).toBeUndefined()
    mount(h(Composer, { ...base, state: { ...running, improvement: { ...progress, phase: "finished" as const } } }))
    expect(button("Improve")).toBeDefined()
  })
})
