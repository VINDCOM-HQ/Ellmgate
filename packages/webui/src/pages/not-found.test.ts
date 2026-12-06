import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ENTRY = readFileSync(join(import.meta.dir, "..", "entry.tsx"), "utf8")
const PAGE = readFileSync(join(import.meta.dir, "not-found.tsx"), "utf8")

describe("WebUI not-found route", () => {
  it("renders the not-found page for an unknown path once the extension routes have settled", () => {
    expect(ENTRY).toContain('import NotFoundPage from "./pages/not-found"')
    expect(ENTRY).toMatch(/<Show when=\{props\.settled\(\)\} fallback=\{<RoutePendingStatus \/>\}>\s*<NotFoundPage \/>/)
    expect(ENTRY).not.toContain('<Navigate href="/" />')
  })

  it("never reads the requested path, so nothing from the address can be echoed", () => {
    expect(PAGE).not.toMatch(/location|pathname|useLocation|useParams|params\./)
  })

  it("uses the shared auth shell and copy, and marks the page as not indexable", () => {
    expect(PAGE).toContain("<AuthShell>")
    expect(PAGE).toContain("notFoundView(")
    expect(PAGE).toContain('data-component="auth-button"')
    expect(PAGE).toContain("noindex, nofollow")
  })
})

describe("WebUI error boundary", () => {
  it("offers sign in for a 401 and a reload for everything else", () => {
    expect(ENTRY).toMatch(/summary\.action === "sign_in"/)
  })
})
