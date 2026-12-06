import { describe, expect, it } from "bun:test"
import { ShadowAiSettings } from "./shadow-ai-settings"

describe("ShadowAiSettings", () => {
  it("fills the default sources for a row stored before sources existed", () => {
    expect(ShadowAiSettings.normalise({ enabled: true, scanIntervalMinutes: 60 })).toEqual({
      enabled: true,
      scanIntervalMinutes: 60,
      sources: { ...ShadowAiSettings.DEFAULT_SOURCES },
      sdkPackagePaths: [],
    })
  })

  it("keeps the privacy-heavier sources off by default", () => {
    expect(ShadowAiSettings.DEFAULT_SOURCES.browserExtensions).toBe(false)
    expect(ShadowAiSettings.DEFAULT_SOURCES.sdkPackages).toBe(false)
  })

  it("fails closed to discovery off when the stored value does not parse", () => {
    expect(ShadowAiSettings.normalise({ enabled: true, scanIntervalMinutes: 1 }).enabled).toBe(false)
    expect(ShadowAiSettings.normalise(null)).toEqual(ShadowAiSettings.DISABLED)
  })

  it("merges a partial update without dropping the other sources", () => {
    const merged = ShadowAiSettings.merge(
      { enabled: true, scanIntervalMinutes: 30 },
      { sources: { browserExtensions: true, cliTools: false } },
    )
    expect(merged.sources).toEqual({ ...ShadowAiSettings.DEFAULT_SOURCES, browserExtensions: true, cliTools: false })
    expect(merged.enabled).toBe(true)
  })

  it("accepts only absolute or home-relative SDK paths without parent segments", () => {
    const ok = ["~/tools/node_modules", "/opt/ai/site-packages", "C:\\ai\\node_modules"]
    const bad = ["relative/path", "~/../other", "/opt/../etc", "~/a\u0000b", ""]
    expect(ok.every((path) => ShadowAiSettings.SdkPackagePath.safeParse(path).success)).toBe(true)
    expect(bad.some((path) => ShadowAiSettings.SdkPackagePath.safeParse(path).success)).toBe(false)
  })

  it("caps the SDK paths an admin can add", () => {
    const paths = Array.from({ length: ShadowAiSettings.MAX_SDK_PACKAGE_PATHS + 1 }, (_, index) => `/opt/p${index}`)
    expect(ShadowAiSettings.Update.safeParse({ sdkPackagePaths: paths }).success).toBe(false)
  })

  it("delivers a strict managed shape to devices", () => {
    expect(ShadowAiSettings.Managed.safeParse(ShadowAiSettings.DISABLED).success).toBe(true)
    expect(ShadowAiSettings.Managed.safeParse({ ...ShadowAiSettings.DISABLED, extra: 1 }).success).toBe(false)
    expect(ShadowAiSettings.Managed.safeParse({ enabled: false, scanIntervalMinutes: 30 }).success).toBe(false)
  })
})
