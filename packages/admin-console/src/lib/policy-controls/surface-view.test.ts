import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import {
  ENGINE_ONLY_NOTE,
  SURFACE_OPTIONS,
  controlOptionTitle,
  controlScopeLabel,
  gatewayControlsNote,
  layerText,
  ruleScopeLabel,
} from "./surface-view"

const ENGINE_LABEL = "Applies to: Desktop, TUI, VS Code"
const ALL_APPS = "Applies to: all apps"

describe("control scope labels", () => {
  it("says which apps each control applies to, from the contract", () => {
    expect(controlScopeLabel("no_shell")).toBe(ENGINE_LABEL)
    expect(controlScopeLabel("no_delete")).toBe(ENGINE_LABEL)
    expect(controlScopeLabel("read_only")).toBe(ALL_APPS)
    expect(controlScopeLabel("block_network")).toBe(ALL_APPS)
    expect(controlScopeLabel("maximum_restriction")).toBe(ALL_APPS)
  })

  it("gives every control in the contract a label and nothing for an unknown control", () => {
    for (const control of PolicyCapabilities.CONTROLS) expect(controlScopeLabel(control.id)).toMatch(/^Applies to: /)
    expect(controlScopeLabel("not_a_control")).toBeNull()
  })

  it("adds the scope to the Add control option's tooltip", () => {
    expect(controlOptionTitle({ id: "no_shell", description: "Turns the shell off." })).toBe(
      `Turns the shell off. ${ENGINE_LABEL}`,
    )
    expect(controlOptionTitle({ id: "unknown", description: "Something." })).toBe("Something.")
  })

  it("names the controls that also apply in the WebUI and integrations", () => {
    expect(gatewayControlsNote()).toBe(
      "Read-Only, No network and Maximum restriction also apply in WebUI and integrations. Every other control applies in Desktop, TUI, VS Code only.",
    )
  })
})

describe("custom rule scope labels", () => {
  it("derives the scope from the rule's permission", () => {
    expect(ruleScopeLabel({ permission: "bash", pattern: "rm *" })).toBe(ENGINE_LABEL)
    expect(ruleScopeLabel({ permission: "capability:file_delete", pattern: "*" })).toBe(ENGINE_LABEL)
    expect(ruleScopeLabel({ permission: "capability:network_outbound", pattern: "*" })).toBe(ALL_APPS)
    expect(ruleScopeLabel({ permission: "webfetch", pattern: "https://docs.example.com/*" })).toBe(ALL_APPS)
    expect(ruleScopeLabel({ permission: "github_*", pattern: "*" })).toBe(ALL_APPS)
  })

  it("derives the scope from the intent when one is set", () => {
    expect(ruleScopeLabel({ permission: "*", pattern: "*", intent: "network" })).toBe(ALL_APPS)
    expect(ruleScopeLabel({ permission: "*", pattern: "*", intent: "write" })).toBe(ENGINE_LABEL)
    expect(ruleScopeLabel({ permission: "*", pattern: "*", intent: "delete" })).toBe(ENGINE_LABEL)
  })

  it("shows nothing until the rule names a permission", () => {
    expect(ruleScopeLabel({ permission: "", pattern: "*" })).toBeNull()
    expect(ruleScopeLabel({ permission: "   ", pattern: "*" })).toBeNull()
  })
})

describe("surface switch", () => {
  it("offers the two surfaces from the contract, engine first", () => {
    expect(SURFACE_OPTIONS.map((option) => option.id)).toEqual(["engine", "gateway"])
    expect(SURFACE_OPTIONS.map((option) => option.label)).toEqual(["Desktop, TUI, VS Code", "WebUI and integrations"])
  })

  it("explains that engine-only controls are not listed on the gateway view", () => {
    expect(ENGINE_ONLY_NOTE).toContain("Desktop, TUI and VS Code")
    expect(ENGINE_ONLY_NOTE).toContain("not listed here")
  })

  it("names the deciding layer for each surface", () => {
    expect(layerText({ kind: "control", control: "Read-Only", policy: "Guard" }, "gateway")).toBe(
      "Read-Only control · Guard",
    )
    expect(layerText({ kind: "rule", policy: "Guard", ruleId: "r1" }, "engine")).toBe("Custom rule · Guard")
    expect(layerText({ kind: "default" }, "engine")).toBe("No policy decides (engine default)")
    expect(layerText({ kind: "default" }, "gateway")).toBe("No policy decides (gateway default)")
  })
})
