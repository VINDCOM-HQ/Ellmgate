import { describe, expect, it } from "bun:test"
import { errorPageTitle, NOT_FOUND_PAGE } from "./error-pages"

describe("NOT_FOUND_PAGE", () => {
  it("keeps the copy generic", () => {
    expect(`${NOT_FOUND_PAGE.title} ${NOT_FOUND_PAGE.message}`).not.toMatch(/nginx|stack|exception|version|\{|\}|<|>/i)
  })
})

describe("errorPageTitle", () => {
  it("leads with the status code", () => {
    expect(errorPageTitle(NOT_FOUND_PAGE)).toBe("404 · Page not found")
  })
})
