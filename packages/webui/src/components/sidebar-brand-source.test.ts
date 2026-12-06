import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { SIDEBAR_MARK_SRC, sidebarBrandSource } from "./sidebar-brand-source"

const PUBLIC_DIR = path.join(import.meta.dir, "..", "..", "public")

describe("sidebarBrandSource", () => {
  it("shows the mark with the dark wordmark on the light theme, like the admin console", () => {
    expect(sidebarBrandSource(undefined, "light")).toEqual({
      kind: "wordmark",
      mark: SIDEBAR_MARK_SRC,
      text: "/assets/branding/text-logo-dark.svg",
    })
  })

  it("shows the light wordmark on the dark theme", () => {
    expect(sidebarBrandSource(null, "dark")).toMatchObject({ text: "/assets/branding/text-logo-light.svg" })
  })

  it("keeps an organisation's own logo and ignores a blank one", () => {
    expect(sidebarBrandSource("  /brand/acme.svg ", "dark")).toEqual({ kind: "custom", src: "/brand/acme.svg" })
    expect(sidebarBrandSource("   ", "dark").kind).toBe("wordmark")
  })

  it("points at assets the WebUI ships", () => {
    for (const theme of ["light", "dark"] as const) {
      const source = sidebarBrandSource(undefined, theme)
      if (source.kind !== "wordmark") throw new Error("expected the wordmark")
      expect(existsSync(path.join(PUBLIC_DIR, source.mark))).toBe(true)
      expect(existsSync(path.join(PUBLIC_DIR, source.text))).toBe(true)
    }
  })
})
