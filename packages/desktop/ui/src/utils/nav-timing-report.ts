export type NavigationRecord = {
  readonly id: string
  readonly dir?: string
  readonly from?: string
  readonly to: string
  readonly trigger?: string
  readonly start: number
  readonly marks: Readonly<Record<string, number>>
}

export type FlushReason = "complete" | "timeout"

export const MILESTONES: readonly string[] = [
  "session:params",
  "session:data-ready",
  "session:first-turn-mounted",
  "storage:file-view-ready",
]

export const routeKey = (dir: string | undefined, to: string) => `${dir ?? ""}:${to}`

export const reachedAllMilestones = (record: NavigationRecord) =>
  MILESTONES.every((milestone) => milestone in record.marks)

const toHundredths = (value: number) => Math.round(value * 100) / 100

export function navigationReport(record: NavigationRecord, reason: FlushReason) {
  const anchorName = "navigate:start" in record.marks ? "navigate:start" : "session:params"
  const anchor = record.marks[anchorName] ?? record.start
  const ms = Object.fromEntries(
    Object.keys(record.marks)
      .toSorted((left, right) => left.localeCompare(right))
      .map((name) => [name, toHundredths(record.marks[name] - anchor)]),
  )
  return {
    type: "perf.session-nav.v0",
    id: record.id,
    dir: record.dir,
    from: record.from,
    to: record.to,
    trigger: record.trigger,
    base: anchorName,
    reason,
    ms,
  }
}
