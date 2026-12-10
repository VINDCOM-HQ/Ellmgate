import { describe, expect, it } from "bun:test"
import { ShadowAiSettings } from "./shadow-ai-settings"

describe("ShadowAiSettings", () => {
  it("fills the default sources for a row stored before sources existed", () => {
    expect(ShadowAiSettings.normalise({ enabled: true, scanIntervalMinutes: 60 })).toEqual({
      enabled: true,
      scanIntervalMinutes: 60,
      sources: { ...ShadowAiSettings.DEFAULT_SOURCES },
      sdkPackagePaths: [],
      workEmailDomains: [],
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

  it("adds the AI agent and MCP server sources, switched on by default", () => {
    expect(ShadowAiSettings.SOURCE_KEYS).toContain("aiAgents")
    expect(ShadowAiSettings.SOURCE_KEYS).toContain("mcpServers")
    expect(ShadowAiSettings.DEFAULT_SOURCES.aiAgents).toBe(true)
    expect(ShadowAiSettings.DEFAULT_SOURCES.mcpServers).toBe(true)
    const stored = { enabled: true, scanIntervalMinutes: 30, sources: { installedApps: false } }
    expect(ShadowAiSettings.normalise(stored).sources.aiAgents).toBe(true)
  })

  it("sends the newer sources whenever discovery is on, so an engine never scans a source the admin did not see", () => {
    const managed = ShadowAiSettings.normalise({ enabled: true, scanIntervalMinutes: 30 })
    const on = ShadowAiSettings.delivered(managed)
    expect(on.sources).toMatchObject({ aiAgents: true, mcpServers: true })
    expect(ShadowAiSettings.Delivered.safeParse(on).success).toBe(true)
    const off = ShadowAiSettings.delivered({ ...managed, sources: { ...managed.sources, mcpServers: false } })
    expect(off.sources).toMatchObject({ aiAgents: true, mcpServers: false })
  })

  it("adds the agent plugin and API key sources, switched on by default and sent only while discovery is on", () => {
    expect(ShadowAiSettings.DEFAULT_SOURCES.agentPlugins).toBe(true)
    expect(ShadowAiSettings.DEFAULT_SOURCES.apiKeys).toBe(true)
    const managed = ShadowAiSettings.normalise({ enabled: true, scanIntervalMinutes: 30 })
    expect(ShadowAiSettings.delivered(managed).sources).toMatchObject({ agentPlugins: true, apiKeys: true })
    const keysOff = ShadowAiSettings.merge(managed, { sources: { apiKeys: false } })
    expect(ShadowAiSettings.delivered(keysOff).sources).toMatchObject({ agentPlugins: true, apiKeys: false })
    const disabled = ShadowAiSettings.delivered(ShadowAiSettings.DISABLED).sources
    expect("agentPlugins" in disabled || "apiKeys" in disabled).toBe(false)
  })

  it("leaves the newer sources out while discovery is off, so engines that predate them keep the config", () => {
    const delivered = ShadowAiSettings.delivered(ShadowAiSettings.DISABLED)
    expect(Object.keys(delivered.sources)).toEqual([
      "installedApps",
      "cliTools",
      "localModelServers",
      "ideExtensions",
      "browserExtensions",
      "modelFiles",
      "sdkPackages",
    ])
  })

  it("reads a delivered config with or without the newer sources", () => {
    const base = ShadowAiSettings.delivered(ShadowAiSettings.DISABLED)
    expect(ShadowAiSettings.Delivered.safeParse(base).success).toBe(true)
    expect(
      ShadowAiSettings.Delivered.safeParse({ ...base, sources: { ...base.sources, aiAgents: false } }).success,
    ).toBe(true)
    expect(ShadowAiSettings.Delivered.safeParse({ ...base, sources: { ...base.sources, plugins: true } }).success).toBe(
      false,
    )
  })

  it("leaves a switched-off posture or account check out, so older engines keep the config", () => {
    const on = { ...ShadowAiSettings.DISABLED, enabled: true }
    const off = ShadowAiSettings.delivered({
      ...on,
      sources: { ...on.sources, agentPosture: false, accountType: false },
    })
    expect("agentPosture" in off.sources).toBe(false)
    expect("accountType" in off.sources).toBe(false)
    expect(off.sources.apiKeys).toBe(true)
  })

  it("adds the agent posture and account type checks, switched on by default and sent only while discovery is on", () => {
    expect(ShadowAiSettings.DEFAULT_SOURCES.agentPosture).toBe(true)
    expect(ShadowAiSettings.DEFAULT_SOURCES.accountType).toBe(true)
    const on = ShadowAiSettings.delivered({ ...ShadowAiSettings.DISABLED, enabled: true })
    expect(on.sources.agentPosture).toBe(true)
    expect(on.sources.accountType).toBe(true)
    const off = ShadowAiSettings.delivered(ShadowAiSettings.DISABLED)
    expect("agentPosture" in off.sources).toBe(false)
    expect("accountType" in off.sources).toBe(false)
  })

  it("normalises work email domains to lower case, sorted and without repeats", () => {
    const merged = ShadowAiSettings.merge(
      {},
      ShadowAiSettings.Update.parse({ workEmailDomains: [" Example.COM ", "corp.example.org", "example.com"] }),
    )
    expect(merged.workEmailDomains).toEqual(["corp.example.org", "example.com"])
  })

  it("refuses work email domains that are not plain domains", () => {
    for (const bad of [
      "localhost",
      "example",
      "-bad.com",
      "bad-.com",
      "a..com",
      "exa mple.com",
      "user@example.com",
      "https://example.com",
    ]) {
      expect(ShadowAiSettings.WorkEmailDomain.safeParse(bad).success).toBe(false)
    }
    const many = Array.from({ length: ShadowAiSettings.MAX_WORK_EMAIL_DOMAINS + 1 }, (_, n) => `d${n}.example.com`)
    expect(ShadowAiSettings.Update.safeParse({ workEmailDomains: many }).success).toBe(false)
  })

  it("delivers work email domains only while discovery is on and some are set", () => {
    const withDomains = { ...ShadowAiSettings.DISABLED, workEmailDomains: ["example.com"] }
    expect("workEmailDomains" in ShadowAiSettings.delivered(withDomains)).toBe(false)
    expect(ShadowAiSettings.delivered({ ...withDomains, enabled: true }).workEmailDomains).toEqual(["example.com"])
    expect("workEmailDomains" in ShadowAiSettings.delivered({ ...ShadowAiSettings.DISABLED, enabled: true })).toBe(
      false,
    )
    expect(
      ShadowAiSettings.Delivered.safeParse(ShadowAiSettings.delivered({ ...withDomains, enabled: true })).success,
    ).toBe(true)
  })

  it("keeps the stored work email domains when an update leaves them out", () => {
    const stored = { enabled: true, workEmailDomains: ["example.com"] }
    expect(ShadowAiSettings.merge(stored, { enabled: false }).workEmailDomains).toEqual(["example.com"])
    expect(ShadowAiSettings.normalise({ enabled: true }).workEmailDomains).toEqual([])
  })
})
