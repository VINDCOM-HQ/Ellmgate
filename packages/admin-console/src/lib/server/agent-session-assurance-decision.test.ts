import { describe, expect, test } from "bun:test"
import { AssuranceDecision } from "./agent-session-assurance-decision"

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

function state(overrides: Partial<AssuranceDecision.State> = {}): AssuranceDecision.State {
  return { level: "idp_auth_time", pinned: false, pending: null, ...overrides }
}

function fresh(subject: string, nowMs = NOW): AssuranceDecision.Context {
  return { subject, interactive: true, nowMs }
}

describe("deployment session assurance decisions", () => {
  test("an upgrade to identity provider sign-in times applies at once and clears a pending downgrade", () => {
    const outcome = AssuranceDecision.decide(
      state({ level: "engine_tracked", pending: { subjects: ["a"], firstAt: NOW } }),
      "idp_auth_time",
      fresh("a"),
    )
    expect(outcome.next).toEqual(state())
    expect(outcome.change).toEqual({ from: "engine_tracked", to: "idp_auth_time", cause: "observed" })
  })

  test("the first observation on an unknown deployment is taken as is", () => {
    const outcome = AssuranceDecision.decide(state({ level: "unknown" }), "engine_tracked", {
      subject: "a",
      interactive: false,
      nowMs: NOW,
    })
    expect(outcome.next.level).toBe("engine_tracked")
    expect(outcome.change?.cause).toBe("observed")
  })

  test("a single stray token without auth_time never downgrades", () => {
    const silent = AssuranceDecision.decide(state(), "engine_tracked", { subject: "a", interactive: false, nowMs: NOW })
    expect(silent.next).toEqual(state())
    expect(silent.change).toBeUndefined()
    const interactive = AssuranceDecision.decide(state(), "engine_tracked", fresh("a"))
    expect(interactive.next.level).toBe("idp_auth_time")
    expect(interactive.next.pending).toEqual({ subjects: ["a"], firstAt: NOW })
    expect(interactive.change).toBeUndefined()
  })

  test("repeated interactive observations never downgrade on their own", () => {
    let current = state()
    for (const subject of ["a", "b", "c", "d", "e"]) {
      const outcome = AssuranceDecision.decide(current, "engine_tracked", fresh(subject))
      expect(outcome.change).toBeUndefined()
      current = outcome.next
    }
    expect(current.level).toBe("idp_auth_time")
    expect(current.pending?.subjects).toEqual(["a", "b", "c", "d", "e"])
  })
  test("observations older than the window start the count again", () => {
    let current = state()
    for (const subject of ["a", "b"]) {
      current = AssuranceDecision.decide(current, "engine_tracked", fresh(subject, NOW)).next
    }
    const late = AssuranceDecision.decide(current, "engine_tracked", fresh("c", NOW + 8 * DAY))
    expect(late.next.level).toBe("idp_auth_time")
    expect(late.next.pending).toEqual({ subjects: ["c"], firstAt: NOW + 8 * DAY })
  })

  test("a strict pin keeps identity provider sign-in times and only records what it saw", () => {
    let current = state({ pinned: true })
    for (const subject of ["a", "b", "c", "d"]) {
      const outcome = AssuranceDecision.decide(current, "engine_tracked", fresh(subject))
      expect(outcome.change).toBeUndefined()
      current = outcome.next
    }
    expect(current.level).toBe("idp_auth_time")
    expect(current.pending?.subjects).toEqual(["a", "b", "c", "d"])
  })

  test("an administrator can confirm a pending downgrade, only when one is pending and strict mode is off", () => {
    const pending = state({ pending: { subjects: ["a"], firstAt: NOW } })
    expect(AssuranceDecision.confirmDowngrade(pending)).toEqual({
      next: state({ level: "engine_tracked" }),
      change: { from: "idp_auth_time", to: "engine_tracked", cause: "administrator" },
    })
    expect(AssuranceDecision.confirmDowngrade(state())).toBe("nothing_pending")
    expect(AssuranceDecision.confirmDowngrade({ ...pending, pinned: true })).toBe("pinned")
  })

  test("strict mode is turned on for an issuer observed sending auth_time and refused for one observed without it", () => {
    expect(AssuranceDecision.pin(state(), true, false)).toEqual({ next: state({ pinned: true }), unobserved: false })
    expect(AssuranceDecision.pin(state({ level: "engine_tracked" }), true, false)).toBe("not_idp_auth_time")
    expect(AssuranceDecision.pin(state({ level: "engine_tracked" }), true, true)).toBe("not_idp_auth_time")
    expect(AssuranceDecision.pin(state({ pinned: true }), true, false)).toBe("unchanged")
    expect(AssuranceDecision.pin(state({ level: "engine_tracked", pinned: true }), false, false)).toEqual({
      next: state({ level: "engine_tracked" }),
      unobserved: false,
    })
  })

  test("strict mode for an issuer no agent has signed in through yet needs the administrator's acknowledgement", () => {
    expect(AssuranceDecision.pin(state({ level: "unknown" }), true, false)).toBe("idp_auth_time_unobserved")
    expect(AssuranceDecision.pin(state({ level: "unknown" }), true, true)).toEqual({
      next: state({ level: "unknown", pinned: true }),
      unobserved: true,
    })
  })

  test("agents are told the deployment requires auth_time while strict mode is on", () => {
    expect(AssuranceDecision.levelForAgents(state())).toBe("idp_auth_time")
    expect(AssuranceDecision.levelForAgents(state({ level: "engine_tracked" }))).toBe("engine_tracked")
    expect(AssuranceDecision.levelForAgents(state({ level: "engine_tracked", pinned: true }))).toBe("idp_auth_time")
  })
  test("the gateway requires auth_time for pinned or identity provider deployments only", () => {
    expect(AssuranceDecision.requireAuthTime(state())).toBe(true)
    expect(AssuranceDecision.requireAuthTime(state({ level: "engine_tracked" }))).toBe(false)
    expect(AssuranceDecision.requireAuthTime(state({ level: "engine_tracked", pinned: true }))).toBe(true)
    expect(AssuranceDecision.requireAuthTime(state({ level: "unknown" }))).toBe(false)
  })

  test("subjects are kept as bounded digests, never in the clear", () => {
    const subjects = AssuranceDecision.subjectKey("alice@example.com")
    expect(subjects).toHaveLength(64)
    expect(subjects).not.toContain("alice")
    let current = state({ pinned: true })
    for (let index = 0; index < 50; index += 1) {
      current = AssuranceDecision.decide(current, "engine_tracked", fresh(`subject-${index}`)).next
    }
    expect(current.pending?.subjects.length).toBeLessThanOrEqual(AssuranceDecision.MAX_PENDING_SUBJECTS)
  })
})

describe("pending downgrade alerts", () => {
  test("raises an alert when the first interactive observation without auth_time arrives, not on later ones", () => {
    const first = AssuranceDecision.decide(state(), "engine_tracked", fresh("a"))
    expect(first.alert).toBe("downgrade_pending")
    const second = AssuranceDecision.decide(first.next, "engine_tracked", fresh("b"))
    expect(second.alert).toBeUndefined()
    const pinned = AssuranceDecision.decide(state({ pinned: true }), "engine_tracked", fresh("a"))
    expect(pinned.alert).toBe("downgrade_pending")
    const silent = AssuranceDecision.decide(state(), "engine_tracked", { subject: "a", interactive: false, nowMs: NOW })
    expect(silent.alert).toBeUndefined()
  })
})
