import { describe, expect, it } from "bun:test"
import { LoggingSettings } from "./logging-settings"

describe("LoggingSettings.Setting", () => {
  it("accepts the four levels and refuses trace", () => {
    for (const level of LoggingSettings.LEVELS) expect(LoggingSettings.Setting.safeParse({ level }).success).toBe(true)
    expect(LoggingSettings.Setting.safeParse({ level: "trace" }).success).toBe(false)
    expect(LoggingSettings.Setting.safeParse({ level: "WARN" }).success).toBe(false)
  })

  it("accepts the seven components and refuses an unknown one", () => {
    const components = Object.fromEntries(LoggingSettings.COMPONENTS.map((component) => [component, "debug"]))
    expect(LoggingSettings.Setting.safeParse({ level: "info", components }).success).toBe(true)
    expect(LoggingSettings.Setting.safeParse({ level: "info", components: { bots: "debug" } }).success).toBe(false)
    expect(LoggingSettings.Setting.safeParse({ level: "info", components: { engine: "trace" } }).success).toBe(false)
  })

  it("refuses unknown members", () => {
    expect(LoggingSettings.Setting.safeParse({ level: "info", format: "json" }).success).toBe(false)
  })
})

describe("LoggingSettings.Update", () => {
  it("clears the setting with a null level", () => {
    expect(LoggingSettings.Update.parse({ level: null })).toEqual({ level: null })
  })

  it("refuses component levels without a default level", () => {
    expect(LoggingSettings.Update.safeParse({ level: null, components: { engine: "debug" } }).success).toBe(false)
  })

  it("refuses a tenant smuggled in the body", () => {
    expect(LoggingSettings.Update.safeParse({ level: "info", tenantId: "x" }).success).toBe(false)
  })
})

describe("LoggingSettings per recipient", () => {
  const setting: LoggingSettings.Setting = {
    level: "warn",
    components: { engine: "debug", netproxy: "error", gateway: "info", webui: "error" },
  }

  it("gives the engine the default level and only the engine-side components", () => {
    expect(LoggingSettings.managedFor(setting)).toEqual({
      level: "warn",
      components: { engine: "debug", netproxy: "error" },
    })
  })

  it("omits the engine components when none are set", () => {
    expect(LoggingSettings.managedFor({ level: "info", components: { gateway: "debug" } })).toEqual({ level: "info" })
  })

  it("resolves the gateway and WebUI level from their override or the default", () => {
    expect(LoggingSettings.gatewayFor(setting)).toEqual({ level: "info" })
    expect(LoggingSettings.webuiFor(setting)).toEqual({ level: "error" })
    expect(LoggingSettings.gatewayFor({ level: "debug" })).toEqual({ level: "debug" })
  })

  it("resolves a client level from the delivered block", () => {
    const managed = LoggingSettings.managedFor(setting)
    expect(LoggingSettings.clientLevel(managed, "engine")).toBe("debug")
    expect(LoggingSettings.clientLevel(managed, "vscode")).toBe("warn")
    expect(LoggingSettings.clientLevel(undefined, "desktop")).toBeUndefined()
  })

  it("normalises components to the defined ones in a fixed order", () => {
    expect(Object.keys(LoggingSettings.normalisedComponents({ webui: "info", engine: "warn" }))).toEqual([
      "engine",
      "webui",
    ])
  })
})

describe("LoggingSettings thresholds", () => {
  it("emits a level at or above the threshold's severity", () => {
    expect(LoggingSettings.emits("error", "warn")).toBe(true)
    expect(LoggingSettings.emits("warn", "warn")).toBe(true)
    expect(LoggingSettings.emits("info", "warn")).toBe(false)
    expect(LoggingSettings.emits("debug", "debug")).toBe(true)
  })

  it("picks the stricter of two levels", () => {
    expect(LoggingSettings.stricter("debug", "warn")).toBe("warn")
    expect(LoggingSettings.stricter("error", "info")).toBe("error")
  })
})

describe("LoggingSettings.fromEffectiveSettings", () => {
  it("reads the logging block of the engine's effective settings", () => {
    expect(LoggingSettings.fromEffectiveSettings({ defaultModel: null, logging: { level: "debug" } })).toEqual({
      level: "debug",
    })
  })

  it("treats a missing, null or invalid block as not configured", () => {
    expect(LoggingSettings.fromEffectiveSettings({ defaultModel: null })).toBeUndefined()
    expect(LoggingSettings.fromEffectiveSettings({ logging: null })).toBeUndefined()
    expect(LoggingSettings.fromEffectiveSettings({ logging: { level: "trace" } })).toBeUndefined()
    expect(LoggingSettings.fromEffectiveSettings(undefined)).toBeUndefined()
  })
})

describe("LoggingSettings debugUntil", () => {
  const NOW = Date.parse("2026-12-05T00:00:00.000Z")
  const UNTIL = "2026-12-06T00:00:00.000Z"

  it("accepts a UTC timestamp only with a debug level somewhere", () => {
    expect(LoggingSettings.Update.safeParse({ level: "debug", debugUntil: UNTIL }).success).toBe(true)
    expect(
      LoggingSettings.Update.safeParse({ level: "warn", components: { gateway: "debug" }, debugUntil: UNTIL }).success,
    ).toBe(true)
    expect(LoggingSettings.Update.safeParse({ level: "info", debugUntil: UNTIL }).success).toBe(false)
    expect(LoggingSettings.Update.safeParse({ level: null, debugUntil: UNTIL }).success).toBe(false)
    expect(LoggingSettings.Update.safeParse({ level: "debug", debugUntil: "2026-12-06T00:00:00+02:00" }).success).toBe(
      false,
    )
    expect(LoggingSettings.Update.safeParse({ level: "debug", debugUntil: "tomorrow" }).success).toBe(false)
  })

  it("requires an end whenever the default or any component is debug", () => {
    expect(LoggingSettings.Update.safeParse({ level: "debug" }).success).toBe(false)
    expect(LoggingSettings.Update.safeParse({ level: "info", components: { webui: "debug" } }).success).toBe(false)
    const missing = LoggingSettings.Update.safeParse({ level: "warn", components: { engine: "debug" } })
    expect(missing.success ? [] : missing.error.issues.map((issue) => issue.path.join("."))).toEqual(["debugUntil"])
    expect(LoggingSettings.Update.safeParse({ level: "info", components: { webui: "warn" } }).success).toBe(true)
    expect(LoggingSettings.Update.safeParse({ level: null }).success).toBe(true)
  })

  it("refuses an end in the past or more than seven days ahead", () => {
    expect(LoggingSettings.debugUntilIssue(UNTIL, NOW)).toBeUndefined()
    expect(LoggingSettings.debugUntilIssue("2026-12-04T23:59:59.000Z", NOW)).toBe("Must be in the future")
    expect(LoggingSettings.debugUntilIssue("2026-12-05T00:00:00.000Z", NOW)).toBe("Must be in the future")
    expect(LoggingSettings.debugUntilIssue("2026-12-12T00:00:00.000Z", NOW)).toBeUndefined()
    expect(LoggingSettings.debugUntilIssue("2026-12-12T00:00:00.001Z", NOW)).toBe("Must be at most seven days ahead")
  })

  it("carries debugUntil only to recipients whose block holds debug", () => {
    const setting: LoggingSettings.Setting = {
      level: "info",
      components: { engine: "debug", gateway: "warn", webui: "debug" },
      debugUntil: UNTIL,
    }
    expect(LoggingSettings.managedFor(setting)).toEqual({
      level: "info",
      components: { engine: "debug" },
      debugUntil: UNTIL,
    })
    expect(LoggingSettings.gatewayFor(setting)).toEqual({ level: "warn" })
    expect(LoggingSettings.webuiFor(setting)).toEqual({ level: "debug", debugUntil: UNTIL })
    expect(LoggingSettings.managedFor({ level: "info", components: { gateway: "debug" }, debugUntil: UNTIL })).toEqual({
      level: "info",
    })
    expect(LoggingSettings.Managed.safeParse(LoggingSettings.managedFor(setting)).success).toBe(true)
  })

  it("reverts debug to info once debugUntil passes", () => {
    expect(LoggingSettings.effectiveLevel("debug", UNTIL, NOW)).toBe("debug")
    expect(LoggingSettings.effectiveLevel("debug", UNTIL, Date.parse(UNTIL))).toBe("info")
    expect(LoggingSettings.effectiveLevel("warn", UNTIL, Date.parse(UNTIL) + 1)).toBe("warn")
    expect(LoggingSettings.effectiveLevel("debug", undefined, NOW)).toBe("debug")
    const managed: LoggingSettings.Managed = { level: "warn", components: { engine: "debug" }, debugUntil: UNTIL }
    expect(LoggingSettings.clientLevel(managed, "engine", NOW)).toBe("debug")
    expect(LoggingSettings.clientLevel(managed, "engine", Date.parse(UNTIL))).toBe("info")
    expect(LoggingSettings.clientLevel(managed, "tui", Date.parse(UNTIL))).toBe("warn")
  })

  it("says how long until a debug level reverts, capped to a timer's range", () => {
    expect(LoggingSettings.revertDelayMs("debug", UNTIL, NOW)).toBe(24 * 60 * 60 * 1000)
    expect(LoggingSettings.revertDelayMs("debug", "2099-01-01T00:00:00.000Z", NOW)).toBe(LoggingSettings.MAX_TIMER_MS)
    expect(LoggingSettings.revertDelayMs("info", UNTIL, NOW)).toBeUndefined()
    expect(LoggingSettings.revertDelayMs("debug", UNTIL, Date.parse(UNTIL))).toBeUndefined()
    expect(LoggingSettings.clientRevertDelayMs({ level: "debug", debugUntil: UNTIL }, "desktop", NOW)).toBe(
      24 * 60 * 60 * 1000,
    )
  })

  it("reads debugUntil from the engine's effective settings", () => {
    expect(LoggingSettings.fromEffectiveSettings({ logging: { level: "debug", debugUntil: UNTIL } })).toEqual({
      level: "debug",
      debugUntil: UNTIL,
    })
  })
})
