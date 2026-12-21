import { describe, expect, it } from "bun:test"
import { EVENT_IDS } from "@vindcom/enterprise-core/audit/event-ids"
import {
  HARNESS_AUDIT_ACTIONS,
  HARNESS_AUDIT_ACTIVITIES,
  HARNESS_AUDIT_LABELS,
  harnessAuditActions,
  isHarnessAuditAction,
  triggerSubjectOf,
} from "./harness-audit-actions"

const HARNESS_EVENT_NAMES = Object.entries(EVENT_IDS.tool_call)
  .filter(([, id]) => id >= 2008 && id <= 2016)
  .map(([name]) => `agent.tool_call.${name}`)

describe("harness audit actions", () => {
  it("lists exactly the nine harness actions 2008-2016 the engine and Enterprise Core define", () => {
    expect([...HARNESS_AUDIT_ACTIONS].sort()).toEqual([...HARNESS_EVENT_NAMES].sort())
    expect(HARNESS_AUDIT_ACTIONS).toHaveLength(9)
  })

  it("gives every harness action its own label", () => {
    const labels = HARNESS_AUDIT_ACTIONS.map((action) => HARNESS_AUDIT_LABELS[action])
    for (const label of labels) expect(label).toBeString()
    expect(new Set(labels).size).toBe(9)
  })

  it("groups the actions into triggers, the improvement loop and lessons, and all of them together", () => {
    expect(HARNESS_AUDIT_ACTIVITIES).toEqual(["harness", "harness_triggers", "improvement_loop", "lessons"])
    expect(harnessAuditActions("harness_triggers")).toEqual([
      "agent.tool_call.trigger_fired",
      "agent.tool_call.trigger_refused",
    ])
    expect(harnessAuditActions("improvement_loop")).toEqual([
      "agent.tool_call.loop_started",
      "agent.tool_call.loop_candidate",
      "agent.tool_call.loop_selected",
      "agent.tool_call.loop_finished",
    ])
    expect(harnessAuditActions("lessons")).toEqual([
      "agent.tool_call.lesson_stored",
      "agent.tool_call.lesson_refused",
      "agent.tool_call.lesson_retired",
    ])
    expect(harnessAuditActions("harness")).toEqual(HARNESS_AUDIT_ACTIONS)
  })

  it("recognises harness actions and nothing else", () => {
    expect(isHarnessAuditAction("agent.tool_call.trigger_fired")).toBe(true)
    expect(isHarnessAuditAction("agent.tool_call.denied")).toBe(false)
    expect(isHarnessAuditAction("agent.tool_call.trigger_fired.extra")).toBe(false)
  })

  it("reads a trigger subject as event, action and name, and refuses anything else", () => {
    expect(triggerSubjectOf("before_finish:run_script:lint")).toEqual({
      event: "before_finish",
      action: "run_script",
      name: "lint",
    })
    expect(triggerSubjectOf("subagent_finished:delegate_check:code-review")).toEqual({
      event: "subagent_finished",
      action: "delegate_check",
      name: "code-review",
    })
    expect(triggerSubjectOf("file_changed:remind:reminder")).toEqual({
      event: "file_changed",
      action: "remind",
      name: "reminder",
    })
    expect(triggerSubjectOf("bash")).toBeNull()
    expect(triggerSubjectOf("nope:run_script:lint")).toBeNull()
    expect(triggerSubjectOf("before_finish:shell:lint")).toBeNull()
    expect(triggerSubjectOf("before_finish:run_script:")).toBeNull()
  })
})
