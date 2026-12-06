import { describe, expect, it } from "bun:test"
import { httpStatusView, notFoundView } from "./http-status-view"

const COVERED = [400, 401, 403, 404, 405, 409, 413, 429, 500, 502, 503, 504] as const

describe("httpStatusView", () => {
  it("gives every covered status its own title and keeps the status", () => {
    const titles = COVERED.map((status) => httpStatusView(status).title)
    expect(new Set(titles).size).toBe(COVERED.length)
    for (const status of COVERED) expect(httpStatusView(status).status).toBe(status)
  })

  it("sends a 401 to sign in and offers a retry for transient failures", () => {
    expect(httpStatusView(401).action).toBe("sign_in")
    for (const status of [409, 429, 500, 502, 503, 504]) expect(httpStatusView(status).action).toBe("reload")
    for (const status of [400, 403, 404, 405, 413]) expect(httpStatusView(status).action).toBe("home")
  })

  it("keeps a 403 generic", () => {
    const view = httpStatusView(403)
    expect(view.title).toBe("Access denied")
    expect(view.description).not.toMatch(/permission (?:to|named)|role|licen[cs]e|because/i)
  })

  it("never puts a number in the copy, so a retry window or limit cannot leak", () => {
    for (const status of COVERED) {
      const view = httpStatusView(status)
      expect(`${view.title} ${view.description}`).not.toMatch(/\d/)
    }
  })

  it("falls back to generic copy for unnamed or invalid statuses", () => {
    expect(httpStatusView(418)).toMatchObject({ status: 418, title: "Request not completed" })
    expect(httpStatusView(507)).toMatchObject({ status: 507, title: "Something went wrong" })
    expect(httpStatusView(200)).toMatchObject({ status: 500, title: "Something went wrong" })
  })
})

describe("notFoundView", () => {
  it("names the page and sends a signed-in person back to chat", () => {
    expect(notFoundView(true)).toEqual({
      title: "Page not found",
      description: "The page you're looking for doesn't exist or has moved.",
      actionLabel: "Back to chat",
      href: "/",
    })
  })

  it("sends a signed-out person to sign in", () => {
    expect(notFoundView(false)).toMatchObject({ actionLabel: "Sign in", href: "/login" })
  })
})
