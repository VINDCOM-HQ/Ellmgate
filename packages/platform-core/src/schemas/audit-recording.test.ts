import { describe, expect, it } from "bun:test"
import { AuditRecording } from "./audit-recording"

const GROUP_A = "a1000000-0000-4000-8000-00000000000a"
const GROUP_B = "a1000000-0000-4000-8000-00000000000b"

describe("AuditRecording.Managed", () => {
  it("accepts the detail with or without a destination", () => {
    expect(AuditRecording.Managed.parse({ detail: "decisions" })).toEqual({ detail: "decisions" })
    expect(AuditRecording.Managed.parse({ detail: "full", destination: "os_log" })).toEqual({
      detail: "full",
      destination: "os_log",
    })
  })

  it("refuses a missing detail, unknown values and extra keys", () => {
    expect(AuditRecording.Managed.safeParse({ destination: "both" }).success).toBe(false)
    expect(AuditRecording.Managed.safeParse({ detail: "everything" }).success).toBe(false)
    expect(AuditRecording.Managed.safeParse({ detail: "full", destination: "syslog" }).success).toBe(false)
    expect(AuditRecording.Managed.safeParse({ detail: "full", extra: true }).success).toBe(false)
  })
})

describe("AuditRecording.DestinationPolicy", () => {
  it("accepts a default with group overrides and lower-cases the group ids", () => {
    const parsed = AuditRecording.DestinationPolicy.parse({
      default: "both",
      overrides: [{ groupId: GROUP_A.toUpperCase(), destination: "console" }],
    })
    expect(parsed).toEqual({ default: "both", overrides: [{ groupId: GROUP_A, destination: "console" }] })
  })

  it("refuses a group listed twice, even in another case", () => {
    const result = AuditRecording.DestinationPolicy.safeParse({
      default: "both",
      overrides: [
        { groupId: GROUP_A, destination: "console" },
        { groupId: GROUP_A.toUpperCase(), destination: "os_log" },
      ],
    })
    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.error.issues[0]?.path).toEqual(["overrides", 1, "groupId"])
  })

  it("refuses more than the maximum overrides, a non-uuid group and extra keys", () => {
    const many = Array.from({ length: AuditRecording.MAX_OVERRIDES + 1 }, (_, index) => ({
      groupId: `a1000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      destination: "console",
    }))
    expect(AuditRecording.DestinationPolicy.safeParse({ default: "both", overrides: many }).success).toBe(false)
    expect(
      AuditRecording.DestinationPolicy.safeParse({
        default: "both",
        overrides: [{ groupId: "group-1", destination: "console" }],
      }).success,
    ).toBe(false)
    expect(AuditRecording.DestinationPolicy.safeParse({ default: "both", overrides: [], tenantId: "x" }).success).toBe(
      false,
    )
    expect(AuditRecording.DestinationPolicy.safeParse({ default: "off", overrides: [] }).success).toBe(false)
  })
})

describe("AuditRecording helpers", () => {
  it("chooses full detail only when the licence grants it", () => {
    expect(AuditRecording.detailFor(true)).toBe("full")
    expect(AuditRecording.detailFor(false)).toBe("decisions")
  })

  it("resolves a group's override, else the default", () => {
    const policy = { default: "os_log" as const, overrides: [{ groupId: GROUP_A, destination: "console" as const }] }
    expect(AuditRecording.resolveDestination(policy, GROUP_A)).toBe("console")
    expect(AuditRecording.resolveDestination(policy, GROUP_A.toUpperCase())).toBe("console")
    expect(AuditRecording.resolveDestination(policy, GROUP_B)).toBe("os_log")
    expect(AuditRecording.resolveDestination(policy, null)).toBe("os_log")
    expect(AuditRecording.resolveDestination(AuditRecording.DEFAULT_POLICY, null)).toBe("both")
  })
})
