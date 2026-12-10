import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createPolicySignals } from "./policy-signals"

describe("createPolicySignals", () => {
  test("stays on update required once the engine reports it", () => {
    createRoot((dispose) => {
      const signals = createPolicySignals()
      expect(signals.updateRequired()).toBe(false)
      signals.markUpdateRequired()
      expect(signals.updateRequired()).toBe(true)
      dispose()
    })
  })

  test("tracks sessions the engine refused with policy_hold until they are cleared", () => {
    createRoot((dispose) => {
      const signals = createPolicySignals()
      signals.markHeldByRefusal("sn_a")
      expect(signals.heldByRefusal("sn_a")).toBe(true)
      expect(signals.heldByRefusal("sn_b")).toBe(false)
      expect(signals.heldByRefusal(undefined)).toBe(false)
      signals.clearHeldByRefusal("sn_a")
      expect(signals.heldByRefusal("sn_a")).toBe(false)
      dispose()
    })
  })
})
