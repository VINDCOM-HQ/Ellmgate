import { describe, expect, test } from "bun:test"
import { claimRecoveryToasts, recoveryToastsOf } from "./recovery-notices"

const TEXT = "Local data on this device could not be opened and was set aside; sign in or enrol again."

const notice = (store: string) => ({
  store,
  reason: "key_missing",
  recoveredAt: "2026-11-23T04:12:09.000Z",
  message: TEXT,
})

describe("recoveryToastsOf", () => {
  test("shows one sticky toast for the claimed notices", () => {
    expect(recoveryToastsOf({ data: [notice("config_trust"), notice("sessions")] })).toEqual([
      { description: TEXT, sticky: true },
    ])
  })

  test("shows nothing for an empty claim or an unexpected reply", () => {
    expect(recoveryToastsOf({ data: [] })).toEqual([])
    expect(recoveryToastsOf({ data: [{ ...notice("sessions"), store: "C:/Users/someone" }] })).toEqual([])
    expect(recoveryToastsOf(undefined)).toEqual([])
  })
})

describe("claimRecoveryToasts", () => {
  test("claims once and reads the reply body", async () => {
    const calls: string[] = []
    const toasts = await claimRecoveryToasts(async () => {
      calls.push("claim")
      return { data: { data: [notice("sessions")] } }
    })
    expect(calls).toEqual(["claim"])
    expect(toasts).toHaveLength(1)
  })

  test("shows nothing when the engine refuses or cannot be reached", async () => {
    expect(
      await claimRecoveryToasts(async () => {
        throw new Error("engine unreachable")
      }),
    ).toEqual([])
  })
})
