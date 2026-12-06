import { describe, expect, it } from "bun:test"
import { COMMUNITY_LAUNCH, countdownTo, formatCountdownUnit, isLaunched } from "./launch"

describe("COMMUNITY_LAUNCH", () => {
  it("matches the VINDCOM site: midnight 7 December 2026 in Sydney", () => {
    expect(COMMUNITY_LAUNCH.at.toISOString()).toBe("2026-12-06T13:00:00.000Z")
    expect(COMMUNITY_LAUNCH.label).toBe("7 December 2026, 12am Sydney time")
  })
})

describe("isLaunched", () => {
  const launchAt = new Date("2026-12-06T13:00:00Z")

  it("is false one millisecond before launch", () => {
    expect(isLaunched(new Date(launchAt.getTime() - 1), launchAt)).toBe(false)
  })

  it("is true at and after launch", () => {
    expect(isLaunched(launchAt, launchAt)).toBe(true)
    expect(isLaunched(new Date(launchAt.getTime() + 1000), launchAt)).toBe(true)
  })
})

describe("countdownTo", () => {
  const launchAt = new Date("2026-12-06T13:00:00Z")

  it("splits the remaining time into days, hours, minutes and seconds", () => {
    const now = new Date(launchAt.getTime() - ((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000)
    expect(countdownTo(launchAt, now)).toEqual({ days: 2, hours: 3, minutes: 4, seconds: 5 })
  })

  it("rounds a partial second up so the last second still shows", () => {
    expect(countdownTo(launchAt, new Date(launchAt.getTime() - 400))).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 1,
    })
  })

  it("returns null once launched", () => {
    expect(countdownTo(launchAt, launchAt)).toBeNull()
  })
})

describe("formatCountdownUnit", () => {
  it("pads single digits", () => {
    expect(formatCountdownUnit(7)).toBe("07")
    expect(formatCountdownUnit(42)).toBe("42")
    expect(formatCountdownUnit(123)).toBe("123")
  })
})
