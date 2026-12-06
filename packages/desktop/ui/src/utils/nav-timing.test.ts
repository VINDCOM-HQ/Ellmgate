import { describe, expect, test } from "bun:test"
import { createNavigationTracker } from "./nav-timing"
import { MILESTONES, navigationReport, reachedAllMilestones, routeKey } from "./nav-timing-report"

const harness = (enabled = true, timeoutMs = 1000) => {
  const reports: ReturnType<typeof navigationReport>[] = []
  const clock = { now: 0 }
  const ids = { next: 0 }
  const tracker = createNavigationTracker({
    enabled,
    clock: () => clock.now,
    newId: () => `nav-${++ids.next}`,
    report: (payload) => reports.push(payload),
    timeoutMs,
  })
  return { tracker, reports, clock }
}

describe("navigationReport", () => {
  test("measures marks from navigate:start, sorted and rounded", () => {
    const report = navigationReport(
      { id: "x", to: "s", start: 1, marks: { "navigate:start": 10, "b:mark": 12.3456, "a:mark": 11 } },
      "complete",
    )
    expect(report.base).toBe("navigate:start")
    expect(Object.keys(report.ms)).toEqual(["a:mark", "b:mark", "navigate:start"])
    expect(report.ms["b:mark"]).toBe(2.35)
  })

  test("falls back to session:params as the anchor", () => {
    const report = navigationReport({ id: "x", to: "s", start: 0, marks: { "session:params": 5 } }, "timeout")
    expect(report.base).toBe("session:params")
    expect(report.ms["session:params"]).toBe(0)
  })

  test("routeKey and milestone detection", () => {
    expect(routeKey(undefined, "a")).toBe(":a")
    const marks = Object.fromEntries(MILESTONES.map((name) => [name, 1]))
    expect(reachedAllMilestones({ id: "x", to: "t", start: 0, marks })).toBe(true)
    expect(reachedAllMilestones({ id: "x", to: "t", start: 0, marks: {} })).toBe(false)
  })
})

describe("createNavigationTracker", () => {
  test("is inert when disabled", () => {
    const { tracker } = harness(false)
    expect(tracker.start({ to: "s" })).toBeUndefined()
    expect(tracker.params({ to: "s" })).toBeUndefined()
  })

  test("links a keyed start to the params call and reports once complete", () => {
    const { tracker, reports, clock } = harness()
    const id = tracker.start({ dir: "/d", to: "s1", trigger: "click" })
    clock.now = 5
    expect(tracker.params({ dir: "/d", to: "s1" })).toBe(id)
    MILESTONES.slice(1).forEach((name, index) => {
      clock.now = 10 + index
      tracker.mark({ dir: "/d", to: "s1", name })
    })
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ id, trigger: "click", reason: "complete", base: "navigate:start" })
    expect(reports[0].ms["session:params"]).toBe(5)
  })

  test("route-driven params get the route trigger and a timeout report", async () => {
    const { tracker, reports } = harness(true, 10)
    tracker.params({ to: "s2" })
    tracker.mark({ to: "s2", name: "session:data-ready" })
    tracker.mark({ to: "s2", name: "session:data-ready" })
    await Bun.sleep(30)
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ trigger: "route", reason: "timeout" })
  })

  test("marks for unknown routes are ignored", () => {
    const { tracker, reports } = harness()
    tracker.mark({ to: "nowhere", name: "x" })
    expect(reports).toHaveLength(0)
  })
})
