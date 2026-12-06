import { describe, expect, it } from "bun:test"
import {
  DEFAULT_TOAST_DURATION_MS,
  ERROR_TOAST_DURATION_MS,
  LEDGER_GRACE_MS,
  createToastLedger,
  glyphForToast,
  isTransientToast,
  ledgerExpiry,
  toastDuration,
  toastKey,
} from "./toast-rules"

describe("isTransientToast", () => {
  it("treats a plain notice as transient", () => {
    expect(isTransientToast({ title: "Saved" })).toBe(true)
  })

  it("leaves notices that callers manage alone", () => {
    expect(isTransientToast({ title: "Update", sticky: true })).toBe(false)
    expect(isTransientToast({ title: "Open", actions: [{ label: "Open", onClick: "dismiss" }] })).toBe(false)
    expect(isTransientToast({ title: "Tracked", onDismiss: () => undefined })).toBe(false)
    expect(isTransientToast({ title: "Working", tone: "loading" })).toBe(false)
  })

  it("counts an empty action list as no actions", () => {
    expect(isTransientToast({ title: "Plain", actions: [] })).toBe(true)
  })
})

describe("toastKey", () => {
  it("gives identical notices the same key", () => {
    const first = toastKey({ tone: "error", title: "Failed to load my-project", description: "Unauthorised" })
    const second = toastKey({ tone: "error", title: "Failed to load my-project", description: "Unauthorised" })
    expect(first).toBe(second)
  })

  it("separates notices that differ in tone, title or description", () => {
    const base = { tone: "error" as const, title: "A", description: "B" }
    const keys = new Set([
      toastKey(base),
      toastKey({ ...base, tone: "neutral" }),
      toastKey({ ...base, title: "A2" }),
      toastKey({ ...base, description: "B2" }),
    ])
    expect(keys.size).toBe(4)
  })

  it("does not let a title and description run together into another notice's key", () => {
    expect(toastKey({ title: "ab", description: "c" })).not.toBe(toastKey({ title: "a", description: "bc" }))
  })

  it("treats a missing tone as neutral", () => {
    expect(toastKey({ title: "x" })).toBe(toastKey({ title: "x", tone: "neutral" }))
  })
})

describe("glyphForToast", () => {
  it("uses the caller's glyph first", () => {
    expect(glyphForToast({ tone: "error", glyph: "circle-ban-sign" })).toBe("circle-ban-sign")
  })

  it("picks a glyph from the tone", () => {
    expect(glyphForToast({})).toBe("circle-info")
    expect(glyphForToast({ tone: "success" })).toBe("circle-check")
    expect(glyphForToast({ tone: "error" })).toBe("circle-alert")
    expect(glyphForToast({ tone: "warning" })).toBe("triangle-alert")
  })

  it("shows no glyph while loading, the spinner stands in", () => {
    expect(glyphForToast({ tone: "loading" })).toBeUndefined()
  })
})

describe("toastDuration", () => {
  it("keeps the caller's duration", () => {
    expect(toastDuration({ tone: "error", duration: 1000 })).toBe(1000)
  })

  it("keeps errors on screen longer than the default", () => {
    expect(toastDuration({ tone: "error" })).toBe(ERROR_TOAST_DURATION_MS)
    expect(toastDuration({ tone: "success" })).toBe(DEFAULT_TOAST_DURATION_MS)
    expect(ERROR_TOAST_DURATION_MS).toBeGreaterThan(DEFAULT_TOAST_DURATION_MS)
  })
})

describe("ledgerExpiry", () => {
  it("outlasts the toast's own timer by the grace period", () => {
    expect(ledgerExpiry({ tone: "error" }, 1000)).toBe(1000 + ERROR_TOAST_DURATION_MS + LEDGER_GRACE_MS)
  })
})

describe("createToastLedger", () => {
  const LATER = 60_000
  const noop = () => undefined

  it("returns the visible toast for a repeated notice and counts the repeat", () => {
    const ledger = createToastLedger()
    const bumps: number[] = []
    ledger.track("k", 7, () => bumps.push(1), LATER)
    expect(ledger.repeat("k", 0)).toBe(7)
    expect(bumps).toHaveLength(1)
  })

  it("forgets a toast once it closes", () => {
    const ledger = createToastLedger()
    ledger.track("k", 7, noop, LATER)
    ledger.forget("k", 7)
    expect(ledger.repeat("k", 0)).toBeUndefined()
  })

  it("ignores a stale close for a key that a newer toast now holds", () => {
    const ledger = createToastLedger()
    ledger.track("k", 7, noop, LATER)
    ledger.track("k", 9, noop, LATER)
    ledger.forget("k", 7)
    expect(ledger.repeat("k", 0)).toBe(9)
  })

  it("stops merging into a toast whose close was never seen once it has expired", () => {
    const ledger = createToastLedger()
    const bumps: number[] = []
    ledger.track("k", 7, () => bumps.push(1), 1000)
    expect(ledger.repeat("k", 1001)).toBeUndefined()
    expect(bumps).toHaveLength(0)
  })

  it("drains every unexpired transient toast and forgets them all", () => {
    const ledger = createToastLedger()
    ledger.track("a", 1, noop, LATER)
    ledger.track("b", 2, noop, LATER)
    ledger.track("c", 3, noop, 10)
    expect([...ledger.drain(100)].sort()).toEqual([1, 2])
    expect(ledger.repeat("a", 100)).toBeUndefined()
    expect(ledger.repeat("b", 100)).toBeUndefined()
  })

  it("does not merge a repeat into a toast that was drained before it ever showed", () => {
    const ledger = createToastLedger()
    ledger.track("copied", 3, noop, LATER)
    ledger.drain(0)
    ledger.track("copied", 4, noop, LATER)
    expect(ledger.repeat("copied", 0)).toBe(4)
  })

  it("sweeps an expired entry when it is next looked up", () => {
    const ledger = createToastLedger()
    ledger.track("k", 7, noop, 1000)
    expect(ledger.repeat("k", 2000)).toBeUndefined()
    ledger.track("k", 8, noop, 5000)
    ledger.forget("k", 7)
    expect(ledger.repeat("k", 2000)).toBe(8)
  })

  it("holds error toasts until every hold is released", () => {
    const ledger = createToastLedger()
    const releaseFirst = ledger.hold()
    const releaseSecond = ledger.hold()
    expect(ledger.held({ tone: "error" })).toBe(true)
    releaseFirst()
    releaseFirst()
    expect(ledger.held({ tone: "error" })).toBe(true)
    releaseSecond()
    expect(ledger.held({ tone: "error" })).toBe(false)
  })

  it("never holds toasts that are not errors, nor ones a caller manages", () => {
    const ledger = createToastLedger()
    ledger.hold()
    expect(ledger.held({ tone: "neutral" })).toBe(false)
    expect(ledger.held({ tone: "success" })).toBe(false)
    expect(ledger.held({ tone: "error", sticky: true })).toBe(false)
  })
})
