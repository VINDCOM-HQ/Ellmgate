import { describe, expect, it } from "bun:test"
import { SecurityConfig } from "./security-config"

describe("SecurityConfig.PackPortable", () => {
  it("accepts every portable setting a config pack carries", () => {
    const parsed = SecurityConfig.PackPortable.parse({
      allowlist: ["allowed-token", "example-key"],
      storeTraceSpans: false,
      allowOperationalLogExport: true,
      siemExportEnabled: true,
      siemExportIntervalMinutes: 120,
    })

    expect(parsed).toEqual({
      allowlist: ["allowed-token", "example-key"],
      storeTraceSpans: false,
      allowOperationalLogExport: true,
      siemExportEnabled: true,
      siemExportIntervalMinutes: 120,
    })
  })

  it("fills the platform defaults for a pack exported before these settings were carried", () => {
    expect(SecurityConfig.PackPortable.parse({})).toEqual({
      allowlist: [],
      storeTraceSpans: true,
      allowOperationalLogExport: false,
      siemExportEnabled: false,
      siemExportIntervalMinutes: 60,
    })
  })

  it("drops the retired auto-approve list from a pack that still carries one", () => {
    const parsed = SecurityConfig.PackPortable.parse({ autoApprovePermissions: ["edit"] })
    expect(parsed).not.toHaveProperty("autoApprovePermissions")
    expect(SecurityConfig.Update.parse({ autoApprovePermissions: ["edit"] })).not.toHaveProperty(
      "autoApprovePermissions",
    )
    expect(SecurityConfig.Info.shape).not.toHaveProperty("autoApprovePermissions")
  })

  it("never yields the SIEM webhook URL even when a pack carries one", () => {
    const parsed = SecurityConfig.PackPortable.parse({
      siemExportEnabled: true,
      siemExportWebhookUrl: "https://collector.example/hec?token=secret-value",
    })

    expect(parsed).not.toHaveProperty("siemExportWebhookUrl")
    expect(JSON.stringify(parsed)).not.toContain("secret-value")
  })

  it("names the SIEM webhook URL as the only security setting a pack must never carry", () => {
    expect(SecurityConfig.PACK_EXCLUDED_KEYS).toEqual(["siemExportWebhookUrl"])
  })

  it.each([
    ["an interval below the minimum", { siemExportIntervalMinutes: 5 }],
    ["an interval above the maximum", { siemExportIntervalMinutes: 1441 }],
    ["a fractional interval", { siemExportIntervalMinutes: 60.5 }],
    ["an allowlist that is not a list", { allowlist: "allowed-token" }],
    ["an empty allowlist entry", { allowlist: [""] }],
    ["an over-long allowlist entry", { allowlist: ["x".repeat(257)] }],
    ["too many allowlist entries", { allowlist: Array.from({ length: 501 }, (_, i) => `entry-${i}`) }],
    ["a non-boolean trace span setting", { storeTraceSpans: "false" }],
    ["a non-boolean log export setting", { allowOperationalLogExport: 1 }],
    ["a non-boolean SIEM switch", { siemExportEnabled: "yes" }],
  ])("rejects %s", (_label, input) => {
    expect(SecurityConfig.PackPortable.safeParse(input).success).toBe(false)
  })
})
