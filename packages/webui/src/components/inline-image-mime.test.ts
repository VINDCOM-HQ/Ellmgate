import { describe, expect, it } from "bun:test"
import { isInlineImage } from "./inline-image-mime"

describe("isInlineImage", () => {
  it("renders the inert raster set inline", () => {
    for (const mime of ["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"]) {
      expect(isInlineImage(mime)).toBe(true)
    }
  })

  it("never renders SVG or other markup/active image types inline", () => {
    for (const mime of ["image/svg+xml", "image/avif", "image/heic", "text/html"]) {
      expect(isInlineImage(mime)).toBe(false)
    }
  })

  it("ignores MIME parameters and is case-insensitive", () => {
    expect(isInlineImage("IMAGE/PNG")).toBe(true)
    expect(isInlineImage("image/jpeg; charset=binary")).toBe(true)
    expect(isInlineImage("image/svg+xml; charset=utf-8")).toBe(false)
  })

  it("rejects empty / non-image MIME", () => {
    expect(isInlineImage("")).toBe(false)
    expect(isInlineImage("application/pdf")).toBe(false)
    expect(isInlineImage("application/octet-stream")).toBe(false)
  })
})
