import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "./policy-capabilities"

describe("where each control applies", () => {
  it("names a surface for every control", () => {
    for (const control of PolicyCapabilities.CONTROLS) {
      expect(control.surfaces.length).toBeGreaterThan(0)
    }
  })

  it("keeps shell, file, script, package, container, system and edit controls to the engine apps", () => {
    const engineOnly = [
      "no_shell",
      "no_delete",
      "block_destructive",
      "no_package_install",
      "no_code_execution",
      "no_system_admin",
      "no_containers",
      "approve_edits",
      "protect_sensitive_files",
    ]
    for (const id of engineOnly) {
      expect(PolicyCapabilities.controlSurfaces(id)).toEqual(["engine"])
    }
  })

  it("applies Read-Only, No network and Maximum restriction in every app", () => {
    for (const id of ["read_only", "block_network", "maximum_restriction"]) {
      expect(PolicyCapabilities.controlSurfaces(id)).toEqual(["engine", "gateway"])
    }
  })

  it("labels the scope for the console", () => {
    expect(PolicyCapabilities.surfaceScopeLabel(["engine"])).toBe("Applies to: Desktop, TUI, VS Code")
    expect(PolicyCapabilities.surfaceScopeLabel(["engine", "gateway"])).toBe("Applies to: all apps")
    expect(PolicyCapabilities.SURFACES.map((surface) => surface.id)).toEqual(["engine", "gateway"])
  })

  it("derives a custom rule's scope from its permission", () => {
    expect(PolicyCapabilities.ruleSurfaces({ permission: "bash" })).toEqual(["engine"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "edit" })).toEqual(["engine"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "capability:file_delete" })).toEqual(["engine"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "*", intent: "write" })).toEqual(["engine"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "webfetch" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "websearch" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "task" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "capability:network_outbound" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "bash:network_outbound" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "*", intent: "network" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "github_create_issue" })).toEqual(["engine", "gateway"])
    expect(PolicyCapabilities.ruleSurfaces({ permission: "*" })).toEqual(["engine", "gateway"])
  })
})
