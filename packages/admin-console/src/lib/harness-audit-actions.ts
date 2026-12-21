const PREFIX = "agent.tool_call."

const TRIGGER_ACTIONS = [`${PREFIX}trigger_fired`, `${PREFIX}trigger_refused`] as const

const LOOP_ACTIONS = [
  `${PREFIX}loop_started`,
  `${PREFIX}loop_candidate`,
  `${PREFIX}loop_selected`,
  `${PREFIX}loop_finished`,
] as const

const LESSON_ACTIONS = [`${PREFIX}lesson_stored`, `${PREFIX}lesson_refused`, `${PREFIX}lesson_retired`] as const

export const HARNESS_AUDIT_ACTIONS: readonly string[] = [...TRIGGER_ACTIONS, ...LOOP_ACTIONS, ...LESSON_ACTIONS]

export const HARNESS_AUDIT_ACTIVITIES = ["harness", "harness_triggers", "improvement_loop", "lessons"] as const

export type HarnessAuditActivity = (typeof HARNESS_AUDIT_ACTIVITIES)[number]

export const HARNESS_AUDIT_ACTIVITY_LABELS: Readonly<Record<HarnessAuditActivity, string>> = {
  harness: "All harness activity",
  harness_triggers: "Harness triggers",
  improvement_loop: "Improvement loop",
  lessons: "Lessons",
}

const ACTIVITY_ACTIONS: Readonly<Record<HarnessAuditActivity, readonly string[]>> = {
  harness: HARNESS_AUDIT_ACTIONS,
  harness_triggers: TRIGGER_ACTIONS,
  improvement_loop: LOOP_ACTIONS,
  lessons: LESSON_ACTIONS,
}

export const HARNESS_AUDIT_LABELS: Readonly<Record<string, string>> = {
  [`${PREFIX}trigger_fired`]: "Harness trigger ran its action",
  [`${PREFIX}trigger_refused`]: "Harness trigger action refused or not run",
  [`${PREFIX}loop_started`]: "Improvement loop started",
  [`${PREFIX}loop_candidate`]: "Improvement loop candidate finished",
  [`${PREFIX}loop_selected`]: "Improvement loop chose a result",
  [`${PREFIX}loop_finished`]: "Improvement loop ended",
  [`${PREFIX}lesson_stored`]: "Lesson stored",
  [`${PREFIX}lesson_refused`]: "Lesson refused by a screen",
  [`${PREFIX}lesson_retired`]: "Lesson retired",
}

export function harnessAuditActions(activity: HarnessAuditActivity): readonly string[] {
  return ACTIVITY_ACTIONS[activity]
}

export function isHarnessAuditAction(action: string): boolean {
  return HARNESS_AUDIT_ACTIONS.includes(action)
}

export const TRIGGER_EVENTS = ["file_changed", "subagent_finished", "check_failed", "before_finish"] as const

export const TRIGGER_ACTION_KINDS = ["run_script", "delegate_check", "remind"] as const

export type TriggerSubject = {
  readonly event: (typeof TRIGGER_EVENTS)[number]
  readonly action: (typeof TRIGGER_ACTION_KINDS)[number]
  readonly name: string
}

function isOneOf<T extends string>(list: readonly T[], value: string | undefined): value is T {
  return value !== undefined && (list as readonly string[]).includes(value)
}

export function triggerSubjectOf(subject: string): TriggerSubject | null {
  const [event, action, ...rest] = subject.split(":")
  const name = rest.join(":")
  if (!isOneOf(TRIGGER_EVENTS, event) || !isOneOf(TRIGGER_ACTION_KINDS, action) || name.length === 0) return null
  return { event, action, name }
}
