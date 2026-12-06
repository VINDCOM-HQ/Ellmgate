import { describe, expect, it } from "bun:test"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { SessionTimeoutPolicy } from "./session-timeout-policy"

describe("SessionTimeoutPolicy", () => {
  it("refuses a session duration of 0 hours because every session keeps an absolute timeout", () => {
    expect(SessionTimeoutPolicy.AbsoluteTimeoutHours.safeParse(0).success).toBe(false)
    expect(SessionTimeoutPolicy.AbsoluteTimeoutHours.safeParse(1).success).toBe(true)
    expect(SessionTimeoutPolicy.AbsoluteTimeoutHours.safeParse(720).success).toBe(true)
    expect(SessionTimeoutPolicy.AbsoluteTimeoutHours.safeParse(721).success).toBe(false)
    expect(SessionTimeoutPolicy.AbsoluteTimeoutHours.safeParse(1.5).success).toBe(false)
  })

  it("enforces the default console session duration for a stored 0 or an out of range value", () => {
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(0)).toBe(8)
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(null)).toBe(8)
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(undefined)).toBe(8)
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(-3)).toBe(8)
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(9000)).toBe(8)
    expect(SessionTimeoutPolicy.consoleAbsoluteHours(12)).toBe(12)
  })

  it("enforces the default agent session duration for a stored 0 or an out of range value", () => {
    expect(SessionTimeoutPolicy.agentAbsoluteHours(0)).toBe(24)
    expect(SessionTimeoutPolicy.agentAbsoluteHours(null)).toBe(24)
    expect(SessionTimeoutPolicy.agentAbsoluteHours(721)).toBe(24)
    expect(SessionTimeoutPolicy.agentAbsoluteHours(168)).toBe(168)
  })

  it("enforces the default agent idle timeout for a stored 0 or an out of range value", () => {
    expect(SessionTimeoutPolicy.agentIdleMinutes(0)).toBe(60)
    expect(SessionTimeoutPolicy.agentIdleMinutes(null)).toBe(60)
    expect(SessionTimeoutPolicy.agentIdleMinutes(481)).toBe(60)
    expect(SessionTimeoutPolicy.agentIdleMinutes(15)).toBe(15)
  })

  it("formats a session duration without ever calling it disabled", () => {
    expect(SessionTimeoutPolicy.formatAbsoluteHours(0)).toBe("0h")
    expect(SessionTimeoutPolicy.formatAbsoluteHours(8)).toBe("8h")
    expect(SessionTimeoutPolicy.formatAbsoluteHours(24)).toBe("1d")
    expect(SessionTimeoutPolicy.formatAbsoluteHours(30)).toBe("1d 6h")
  })

  it("sends agents a timeout pair that the bootstrap contract accepts, never 0", () => {
    const contract = ManagedConfigV2.BootstrapTenant.pick({
      agentIdleTimeoutMinutes: true,
      agentAbsoluteTimeoutHours: true,
    })
    for (const stored of [
      { agentIdleTimeoutMinutes: 0, agentAbsoluteTimeoutHours: 0 },
      { agentIdleTimeoutMinutes: 15, agentAbsoluteTimeoutHours: 8 },
      { agentIdleTimeoutMinutes: null, agentAbsoluteTimeoutHours: null },
    ]) {
      expect(contract.safeParse(SessionTimeoutPolicy.agentTimeouts(stored)).success).toBe(true)
    }
    expect(SessionTimeoutPolicy.agentTimeouts({ agentIdleTimeoutMinutes: 0, agentAbsoluteTimeoutHours: 0 })).toEqual({
      agentIdleTimeoutMinutes: 60,
      agentAbsoluteTimeoutHours: 24,
    })
  })

  it("sends the same timeout pair as the config section every refresh and the config stream deliver", () => {
    for (const stored of [
      { agentIdleTimeoutMinutes: 0, agentAbsoluteTimeoutHours: 0 },
      { agentIdleTimeoutMinutes: 45, agentAbsoluteTimeoutHours: 12 },
      { agentIdleTimeoutMinutes: null, agentAbsoluteTimeoutHours: null },
    ]) {
      const section = ManagedConfigV2.SessionTimeouts.parse(SessionTimeoutPolicy.agentTimeouts(stored))
      expect(section).toEqual(SessionTimeoutPolicy.agentTimeouts(stored))
    }
    expect(
      ManagedConfigV2.SessionTimeouts.safeParse({ agentIdleTimeoutMinutes: 0, agentAbsoluteTimeoutHours: 24 }).success,
    ).toBe(false)
  })
})
