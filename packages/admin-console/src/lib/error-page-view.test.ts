import { describe, expect, it } from "bun:test"
import { errorPageView } from "./error-page-view.ts"

const COVERED = [400, 401, 403, 404, 405, 409, 413, 429, 500, 502, 503, 504] as const

describe("errorPageView", () => {
  it("gives every covered status its own title and keeps the status", () => {
    const titles = COVERED.map((status) => errorPageView(status, true).title)
    expect(new Set(titles).size).toBe(COVERED.length)
    for (const status of COVERED) expect(errorPageView(status, true).status).toBe(status)
  })

  it("names the not-found state and sends a signed-in person to the Dashboard", () => {
    const view = errorPageView(404, true)
    expect(view.title).toBe("Page not found")
    expect(view.primary).toEqual({ kind: "link", label: "Back to Dashboard", href: "/" })
    expect(view.secondary).toBeNull()
    expect(view.showReference).toBe(false)
  })

  it("sends a signed-out person to sign in from the not-found state", () => {
    expect(errorPageView(404, false).primary).toEqual({ kind: "link", label: "Sign in", href: "/login" })
  })

  it("always sends a 401 to sign in, signed in or not", () => {
    expect(errorPageView(401, true).primary).toEqual({ kind: "link", label: "Sign in", href: "/login" })
    expect(errorPageView(401, false).primary).toEqual({ kind: "link", label: "Sign in", href: "/login" })
  })

  it("keeps the 403 generic, never naming a permission or a reason", () => {
    const view = errorPageView(403, true)
    expect(view.title).toBe("Access denied")
    expect(view.message).not.toMatch(/permission (?:to|named)|role|licen[cs]e|because/i)
  })

  it.each([409, 429, 500, 502, 503, 504])("offers a retry first for %p", (status) => {
    const view = errorPageView(status, true)
    expect(view.primary.kind).toBe("reload")
    expect(view.secondary).toEqual({ kind: "link", label: "Back to Dashboard", href: "/" })
  })

  it("offers sign in rather than the Dashboard as the second action when signed out", () => {
    expect(errorPageView(503, false).secondary).toEqual({ kind: "link", label: "Sign in", href: "/login" })
  })

  it("never puts a number in the copy, so a retry window or limit cannot leak", () => {
    for (const status of COVERED) {
      const view = errorPageView(status, true)
      expect(`${view.title} ${view.message}`).not.toMatch(/\d/)
    }
  })

  it("shows a support reference for server failures but not for not-found or sign-in", () => {
    expect(errorPageView(500, true).showReference).toBe(true)
    expect(errorPageView(503, true).showReference).toBe(true)
    expect(errorPageView(401, true).showReference).toBe(false)
    expect(errorPageView(404, true).showReference).toBe(false)
  })

  it("falls back to generic copy for statuses it does not name", () => {
    expect(errorPageView(418, true)).toMatchObject({ status: 418, title: "Request not completed" })
    expect(errorPageView(507, true)).toMatchObject({ status: 507, title: "Something went wrong" })
  })

  it("treats a status outside the error range as a server failure", () => {
    expect(errorPageView(200, true)).toMatchObject({ status: 500, title: "Something went wrong" })
    expect(errorPageView(Number.NaN, true)).toMatchObject({ status: 500 })
  })
})
