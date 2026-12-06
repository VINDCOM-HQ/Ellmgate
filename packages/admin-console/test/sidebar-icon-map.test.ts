import { describe, expect, it } from "bun:test"
import { resolveSidebarIcon } from "../src/lib/sidebar-icon-map"
import { sidebarNav } from "../src/lib/sidebar-nav"

describe("sidebarIconMap", () => {
  it("resolves icons for every sidebar nav item", () => {
    for (const item of sidebarNav) {
      expect(resolveSidebarIcon(item.icon)).toBeDefined()
    }
  })

  it("resolves the Source Compiler inbox icon", () => {
    const item = sidebarNav.find((entry) => entry.href === "/wiki/source-compiler")
    expect(item?.icon).toBe("inbox")
    expect(resolveSidebarIcon("inbox")).toBeDefined()
  })
})
