import { describe, expect, it } from "bun:test"
import { AppDefaultAgents } from "./app-default-agents"

describe("app default agents", () => {
  it("covers every app the managed config names", () => {
    expect([...AppDefaultAgents.APPS]).toEqual(["desktop", "tui", "vscode", "webui", "bots"])
  })

  it("refuses unknown apps and malformed agent names", () => {
    expect(AppDefaultAgents.Settings.safeParse({ mainframe: "build" }).success).toBe(false)
    expect(AppDefaultAgents.Settings.safeParse({ tui: "Build" }).success).toBe(false)
    expect(AppDefaultAgents.Settings.safeParse({ tui: "../x" }).success).toBe(false)
    expect(AppDefaultAgents.Settings.safeParse({ tui: "a".repeat(129) }).success).toBe(false)
    expect(AppDefaultAgents.Update.safeParse({ tui: null }).success).toBe(true)
  })

  it("reads a stored value defensively", () => {
    expect(AppDefaultAgents.stored({ desktop: "reviewer" })).toEqual({ desktop: "reviewer" })
    expect(AppDefaultAgents.stored({ desktop: 4 })).toEqual({})
    expect(AppDefaultAgents.stored(null)).toEqual({})
  })

  it("applies an update without mutating the current settings", () => {
    const current = { desktop: "reviewer", tui: "plan" }
    const next = AppDefaultAgents.apply(current, { tui: null, webui: "helper" })
    expect(next).toEqual({ desktop: "reviewer", webui: "helper" })
    expect(current).toEqual({ desktop: "reviewer", tui: "plan" })
  })

  it("falls back to the organisation default for an app without its own", () => {
    expect(AppDefaultAgents.forApp({ webui: "reviewer" }, "build", "webui")).toBe("reviewer")
    expect(AppDefaultAgents.forApp({}, "build", "webui")).toBe("build")
    expect(AppDefaultAgents.forApp({}, null, "tui")).toBeUndefined()
    expect(AppDefaultAgents.forApp({}, "", "tui")).toBeUndefined()
  })

  it("lists each named agent once", () => {
    expect(AppDefaultAgents.named({ desktop: "a", tui: "a", bots: "b" })).toEqual(["a", "b"])
  })
})
