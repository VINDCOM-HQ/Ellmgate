import { createStructuredLogger } from "@ellmgate-ai/util/structured-logger"
import {
  navigationReport,
  reachedAllMilestones,
  routeKey,
  type FlushReason,
  type NavigationRecord,
} from "./nav-timing-report"

type TrackerDeps = {
  enabled: boolean
  clock: () => number
  newId: () => string
  report: (payload: ReturnType<typeof navigationReport>) => void
  timeoutMs: number
}

type RouteInput = { dir?: string; from?: string; to: string }

export function createNavigationTracker(deps: TrackerDeps) {
  const records = new Map<string, NavigationRecord>()
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  const awaitingParams = new Map<string, string>()
  const liveByRoute = new Map<string, string>()

  const finish = (id: string, reason: FlushReason) => {
    const record = records.get(id)
    if (!record) return
    clearTimeout(deadlines.get(id))
    deadlines.delete(id)
    records.delete(id)
    deps.report(navigationReport(record, reason))
  }

  const finishIfComplete = (id: string) => {
    const record = records.get(id)
    if (record && reachedAllMilestones(record)) finish(id, "complete")
  }

  const open = (seed: Omit<NavigationRecord, "marks">) => {
    const existing = records.get(seed.id)
    if (existing) return existing
    const created: NavigationRecord = { ...seed, marks: {} }
    records.set(seed.id, created)
    deadlines.set(
      seed.id,
      setTimeout(() => finish(seed.id, "timeout"), deps.timeoutMs),
    )
    return created
  }

  const stamp = (record: NavigationRecord, name: string, at: number) => {
    records.set(record.id, { ...record, marks: { ...record.marks, [name]: at } })
  }

  const start = (input: RouteInput & { trigger?: string }) => {
    if (!deps.enabled) return
    const id = deps.newId()
    const at = deps.clock()
    stamp(open({ ...input, id, start: at }), "navigate:start", at)
    awaitingParams.set(routeKey(input.dir, input.to), id)
    return id
  }

  const params = (input: RouteInput) => {
    if (!deps.enabled) return
    const route = routeKey(input.dir, input.to)
    const handedOff = awaitingParams.get(route)
    awaitingParams.delete(route)
    const id = handedOff ?? deps.newId()
    const at = deps.clock()
    stamp(open({ ...input, id, start: at, trigger: handedOff ? "key" : "route" }), "session:params", at)
    liveByRoute.set(route, id)
    finishIfComplete(id)
    return id
  }

  const mark = (input: { dir?: string; to: string; name: string }) => {
    if (!deps.enabled) return
    const id = liveByRoute.get(routeKey(input.dir, input.to))
    const record = id ? records.get(id) : undefined
    if (!record || input.name in record.marks) return
    stamp(record, input.name, deps.clock())
    finishIfComplete(record.id)
  }

  return { start, params, mark }
}

const perfLog = createStructuredLogger({ service: "app.perf", minLevel: "debug" })

const randomId = () =>
  crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16)).join("")

const tracker = createNavigationTracker({
  enabled: import.meta.env.DEV,
  clock: () => performance.now(),
  newId: randomId,
  report: (payload) => perfLog.debug("perf.session-nav", payload),
  timeoutMs: 5000,
})

export const beginNavTiming = tracker.start
export const noteNavParams = tracker.params
export const noteNavMilestone = tracker.mark
