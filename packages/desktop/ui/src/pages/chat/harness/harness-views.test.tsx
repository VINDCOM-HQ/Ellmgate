import { afterEach, describe, expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { render } from "solid-js/web"
import type { HarnessLesson, SubAgentRun } from "@ellmgate-ai/sdk"
import { dict as en } from "@/i18n/en"
import { ImprovementCard } from "./improvement-card"
import { loopView } from "./improvement"
import { SubAgentPanel } from "./sub-agent-panel"
import { TriggerResultList } from "./trigger-result-list"
import { triggerResult } from "./trigger-results"
import type { LessonDecision } from "./use-session-harness"

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

const t = (key: string, vars?: Record<string, string | number | boolean>) =>
  (en as Record<string, string>)[key]?.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(vars?.[name] ?? "")) ??
  key

function mount(view: () => JSX.Element) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(view, host))
  return host
}

const tokens = { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

const run = (sessionId: string, parentId: string, extra: Partial<SubAgentRun> = {}): SubAgentRun => ({
  sessionId,
  parentId,
  agent: "explore",
  title: `Look at ${sessionId}`,
  status: "running",
  createdAt: "2026-12-18T01:00:00.000Z",
  ...extra,
})

describe("SubAgentPanel", () => {
  const runs = [
    run("sn_a", "sn_root", {
      status: "waiting",
      scope: ["src/**", "docs/**"],
      usage: { own: { costUsd: 0.1, tokens }, subtree: { costUsd: 0.25, tokens }, byPersona: [] },
    }),
    run("sn_b", "sn_a", { agent: "code-review", status: "finished", probe: { loopId: "lp", index: 1 } }),
  ]

  test("summarises the tree and opens it on demand", () => {
    const host = mount(() => <SubAgentPanel rootId="sn_root" runs={runs} t={t} onOpen={() => undefined} />)
    expect(host.querySelector('[data-slot="sub-agent-count"]')?.textContent).toBe("2")
    expect(host.querySelector('[data-slot="sub-agent-waiting"]')?.textContent).toBe("1 waiting on you")
    expect(host.querySelector('[data-slot="sub-agent-list"]')).toBeNull()
    host.querySelector<HTMLButtonElement>('[data-slot="sub-agent-toggle"]')?.click()
    expect(host.querySelectorAll('[data-slot="sub-agent-row"]')).toHaveLength(2)
  })

  test("shows each sub-agent's status, scope, attempt and cost, indented under its parent", () => {
    const host = mount(() => <SubAgentPanel rootId="sn_root" runs={runs} t={t} onOpen={() => undefined} />)
    host.querySelector<HTMLButtonElement>('[data-slot="sub-agent-toggle"]')?.click()
    const [first, second] = [...host.querySelectorAll<HTMLElement>('[data-slot="sub-agent-row"]')]
    expect(first?.querySelector('[data-slot="sub-agent-status"]')?.textContent).toBe("Waiting on you")
    expect(first?.querySelector('[data-slot="sub-agent-scope"]')?.textContent).toBe("src/**+1 more")
    expect(first?.querySelector('[data-slot="sub-agent-cost"]')?.textContent).toBe("$0.25")
    expect(second?.textContent).toContain("Improvement attempt 1")
    expect(second?.style.paddingLeft).toBe("0.875rem")
  })

  test("jumps to a sub-agent's session", () => {
    const opened: string[] = []
    const host = mount(() => <SubAgentPanel rootId="sn_root" runs={runs} t={t} onOpen={(id) => opened.push(id)} />)
    host.querySelector<HTMLButtonElement>('[data-slot="sub-agent-toggle"]')?.click()
    host.querySelectorAll<HTMLButtonElement>('[data-action="open-sub-agent"]')[1]?.click()
    expect(opened).toEqual(["sn_b"])
  })

  test("renders a hostile title as text", () => {
    const hostile = [run("sn_x", "sn_root", { title: "<img src=x onerror=alert(1)>" })]
    const host = mount(() => <SubAgentPanel rootId="sn_root" runs={hostile} t={t} onOpen={() => undefined} />)
    host.querySelector<HTMLButtonElement>('[data-slot="sub-agent-toggle"]')?.click()
    expect(host.querySelector("img")).toBeNull()
  })

  test("renders nothing without sub-agents", () => {
    expect(mount(() => <SubAgentPanel rootId="sn_root" runs={[]} t={t} onOpen={() => undefined} />).innerHTML).toBe("")
  })
})

describe("TriggerResultList", () => {
  const failed = triggerResult({
    resultId: "tr_1",
    sessionId: "sn",
    event: "before_finish",
    action: "run_script",
    name: "lint",
    outcome: "failed",
    exitCode: 2,
  })
  const delegated = triggerResult({
    resultId: "tr_2",
    sessionId: "sn",
    event: "file_changed",
    action: "delegate_check",
    name: "code-review",
    outcome: "delegated",
    childSessionId: "sn_review",
  })

  test("shows the name, event, outcome and exit code", () => {
    const host = mount(() => <TriggerResultList results={[failed]} t={t} />)
    const row = host.querySelector('[data-slot="trigger-result"]')
    expect(row?.getAttribute("data-outcome")).toBe("failed")
    expect(row?.textContent).toBe("Checklintbefore finishingFailedexit code 2")
  })

  test("opens the reviewer a check started", () => {
    const opened: string[] = []
    const host = mount(() => <TriggerResultList results={[delegated]} t={t} onOpenSession={(id) => opened.push(id)} />)
    host.querySelector<HTMLButtonElement>('[data-action="open-reviewer"]')?.click()
    expect(opened).toEqual(["sn_review"])
  })

  test("renders nothing without results", () => {
    expect(mount(() => <TriggerResultList results={[]} t={t} />).innerHTML).toBe("")
  })
})

describe("ImprovementCard", () => {
  const lesson = { id: "ls_1", note: "Run the targeted tests before the full suite." } as HarnessLesson
  const loop = loopView({
    sessionId: "sn_root",
    loopId: "lp_1",
    phase: "probing",
    probes: [
      { index: 0, sessionId: "sn_p0", status: "finished", costUsd: 0.12 },
      { index: 1, sessionId: "sn_p1", status: "running", costUsd: 0.05 },
    ],
    costUsd: 0.17,
    ceilingUsd: 1,
  })

  function card(lessonShown: HarnessLesson | undefined, decided: LessonDecision[] = []) {
    return mount(() => (
      <ImprovementCard
        loop={loop}
        lesson={lessonShown}
        deciding={false}
        t={t}
        onDecide={(_, decision) => decided.push(decision)}
        onDismiss={() => undefined}
        onManageLessons={() => undefined}
      />
    ))
  }

  test("shows the phase, each attempt and the spend against the ceiling", () => {
    const host = card(undefined)
    expect(host.querySelector('[data-slot="improvement-phase"]')?.textContent).toBe("Trying approaches")
    const attempts = [...host.querySelectorAll('[data-slot="improvement-attempt"]')]
    expect(attempts.map((row) => row.firstElementChild?.textContent)).toEqual([
      "Improvement base attempt",
      "Improvement attempt 1",
    ])
    expect(host.querySelector('[data-slot="improvement-spend"]')?.textContent).toBe("$0.17 of $1.00")
    expect(host.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("17")
  })

  test("offers Keep and Discard for the pending lesson", () => {
    const decided: LessonDecision[] = []
    const host = card(lesson, decided)
    expect(host.querySelector('[data-slot="pending-lesson-note"]')?.textContent).toBe(lesson.note)
    host.querySelector<HTMLButtonElement>('[data-action="discard-lesson"]')?.click()
    host.querySelector<HTMLButtonElement>('[data-action="keep-lesson"]')?.click()
    expect(decided).toEqual(["discard", "keep"])
  })
})
