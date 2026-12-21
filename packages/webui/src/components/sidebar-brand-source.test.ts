import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { SIDEBAR_MARK_SRC, sidebarBrandSource } from "./sidebar-brand-source"

const PUBLIC_DIR = path.join(import.meta.dir, "..", "..", "public")

describe("sidebarBrandSource", () => {
  it("uses the Console wordmark on the shared brand frame", () => {
    expect(sidebarBrandSource(undefined)).toEqual({
      kind: "wordmark",
      mark: SIDEBAR_MARK_SRC,
      text: "/assets/branding/text-logo-light.svg",
    })
  })

  it("keeps an organisation's own logo and ignores a blank one", () => {
    expect(sidebarBrandSource("  /brand/acme.svg ")).toEqual({ kind: "custom", src: "/brand/acme.svg" })
    expect(sidebarBrandSource("   ").kind).toBe("wordmark")
  })

  it("points at assets the WebUI ships", () => {
    const source = sidebarBrandSource(undefined)
    if (source.kind !== "wordmark") throw new Error("expected the wordmark")
    expect(existsSync(path.join(PUBLIC_DIR, source.mark))).toBe(true)
    expect(existsSync(path.join(PUBLIC_DIR, source.text))).toBe(true)
  })
})
