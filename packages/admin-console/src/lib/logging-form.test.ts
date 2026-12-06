import { describe, expect, it } from "bun:test"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import {
  DEBUG_END_LABELS,
  INHERIT,
  UNSET,
  KEEP_DEBUG_END,
  componentChoice,
  debugEndChoice,
  debugEndStatus,
  effectiveLevel,
  formFromView,
  levelChoice,
  loggingStatusMessage,
  updateFromForm,
  usesDebug,
  withComponent,
  withDebugEnd,
  withLevel,
} from "./logging-form"

const STORED: LoggingSettings.View = {
  level: "warn",
  components: { engine: "debug", webui: "error" },
  debugUntil: null,
  updatedAt: "2026-12-05T00:00:00.000Z",
}

const NOW = Date.parse("2026-12-05T12:00:00.000Z")

describe("logging form", () => {
  it("starts every component on the default level when nothing is configured", () => {
    const form = formFromView(LoggingSettings.UNCONFIGURED)
    expect(form.level).toBe(UNSET)
    expect(LoggingSettings.COMPONENTS.every((component) => form.components[component] === INHERIT)).toBe(true)
    expect(updateFromForm(form)).toEqual({ level: null })
  })

  it("round-trips the stored setting into an update the API accepts", () => {
    const update = updateFromForm(formFromView(STORED, NOW), NOW)
    expect(update).toEqual({
      level: "warn",
      components: { engine: "debug", webui: "error" },
      debugUntil: "2026-12-06T12:00:00.000Z",
    })
    expect(LoggingSettings.Update.safeParse(update).success).toBe(true)
  })

  it("drops component levels when the default level is cleared", () => {
    const form = withLevel(formFromView(STORED), UNSET)
    expect(updateFromForm(form)).toEqual({ level: null })
  })

  it("sends only the components that differ from the default", () => {
    const form = withComponent(withComponent(formFromView(STORED), "engine", INHERIT), "gateway", "info")
    expect(updateFromForm(form)).toEqual({ level: "warn", components: { gateway: "info", webui: "error" } })
    expect(updateFromForm(withComponent(form, "gateway", INHERIT))).toEqual({
      level: "warn",
      components: { webui: "error" },
    })
  })

  it("leaves the form it changes untouched", () => {
    const form = formFromView(STORED)
    withComponent(form, "tui", "debug")
    withLevel(form, "error")
    expect(form).toEqual(formFromView(STORED))
  })

  it("maps select values to choices and refuses trace", () => {
    expect(levelChoice("debug")).toBe("debug")
    expect(levelChoice("trace")).toBe(UNSET)
    expect(componentChoice("trace")).toBe(INHERIT)
    expect(componentChoice("error")).toBe("error")
  })

  it("describes each component's effective level", () => {
    const form = formFromView(STORED)
    expect(effectiveLevel(form, "engine")).toBe("Debug")
    expect(effectiveLevel(form, "tui")).toBe("Warning")
    expect(effectiveLevel(formFromView(LoggingSettings.UNCONFIGURED), "tui")).toBe("Built-in default")
  })

  it("flags debug anywhere so the panel can warn about volume", () => {
    expect(usesDebug(formFromView(STORED))).toBe(true)
    expect(usesDebug(withComponent(formFromView(STORED), "engine", INHERIT))).toBe(false)
    expect(usesDebug(formFromView(LoggingSettings.UNCONFIGURED))).toBe(false)
  })

  it("explains refusals", () => {
    expect(loggingStatusMessage(403, "x")).toContain("administrators")
    expect(loggingStatusMessage(400, "x")).toContain("log levels")
    expect(loggingStatusMessage(500, "fallback")).toBe("fallback")
  })

  it("gives a saved debug level that has no end the default end, and never offers no end", () => {
    const form = formFromView(STORED, NOW)
    expect(form.debugEnd).toBe("24h")
    expect(updateFromForm(form, NOW)).toEqual({
      level: "warn",
      components: { engine: "debug", webui: "error" },
      debugUntil: "2026-12-06T12:00:00.000Z",
    })
    expect(debugEndChoice("none", form)).toBe("24h")
    expect(Object.keys(DEBUG_END_LABELS)).toEqual(["1h", "24h", "7d"])
    const ending = withDebugEnd(form, debugEndChoice("1h", form))
    const update = updateFromForm(ending, NOW)
    expect(update.debugUntil).toBe("2026-12-05T13:00:00.000Z")
    expect(LoggingSettings.Update.safeParse(update).success).toBe(true)
    expect(LoggingSettings.debugUntilIssue(updateFromForm(withDebugEnd(form, "7d"), NOW).debugUntil ?? "", NOW)).toBe(
      undefined,
    )
  })

  it("defaults a newly chosen debug level to a 24 hour end and sends no end without debug", () => {
    const fresh = formFromView(LoggingSettings.UNCONFIGURED, NOW)
    expect(updateFromForm(withLevel(fresh, "debug"), NOW).debugUntil).toBe("2026-12-06T12:00:00.000Z")
    expect(updateFromForm(withLevel(fresh, "info"), NOW).debugUntil).toBeUndefined()
    const componentDebug = withComponent(withLevel(fresh, "warn"), "gateway", "debug")
    const update = updateFromForm(componentDebug, NOW)
    expect(update.debugUntil).toBe("2026-12-06T12:00:00.000Z")
    expect(LoggingSettings.Update.safeParse(update).success).toBe(true)
  })

  it("keeps a saved future end and replaces an ended one", () => {
    const future = { ...STORED, debugUntil: "2026-12-05T18:00:00.000Z" }
    const kept = formFromView(future, NOW)
    expect(kept.debugEnd).toBe(KEEP_DEBUG_END)
    expect(updateFromForm(kept, NOW).debugUntil).toBe("2026-12-05T18:00:00.000Z")
    const ended = formFromView({ ...STORED, debugUntil: "2026-12-05T06:00:00.000Z" }, NOW)
    expect(ended.debugEnd).toBe("24h")
    expect(debugEndChoice(KEEP_DEBUG_END, formFromView(STORED, NOW))).toBe("24h")
    expect(debugEndChoice("forever", kept)).toBe("24h")
  })

  it("describes the time left and an ended debug period", () => {
    expect(debugEndStatus(null, NOW)).toBeNull()
    expect(debugEndStatus("2026-12-05T15:30:00.000Z", NOW)).toContain("3 h 30 min")
    expect(debugEndStatus("2026-12-05T12:20:00.000Z", NOW)).toContain("20 min")
    expect(debugEndStatus("2026-12-10T12:00:00.000Z", NOW)).toContain("5 days")
    expect(debugEndStatus("2026-12-05T11:00:00.000Z", NOW)).toContain("reverted to Information")
  })

  it("explains a gateway that cannot take a level yet", () => {
    expect(loggingStatusMessage(409, "x")).toContain("gateway")
  })
})
