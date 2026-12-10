import { describe, expect, test } from "bun:test"
import {
  PAGE_PREVIEWS_UNLOADED,
  pagePreviewsRequest,
  pagePreviewsSaveError,
  pagePreviewsSavedMessage,
  pagePreviewsState,
  pagePreviewsUpdatedText,
} from "./page-previews-view"

describe("page previews view", () => {
  test("reads the stored setting and its version from the response", () => {
    const body = { data: { pagePreviewsToModel: false, updatedAt: "2026-12-07T00:00:00.000Z" } }
    expect(pagePreviewsState(body, '"v1"')).toEqual({
      settings: { pagePreviewsToModel: false, updatedAt: "2026-12-07T00:00:00.000Z" },
      etag: '"v1"',
    })
  })

  test("refuses a response that is not the settings view", () => {
    expect(pagePreviewsState({ data: { pagePreviewsToModel: "yes", updatedAt: null } }, null)).toBeNull()
    expect(pagePreviewsState({ data: { pagePreviewsToModel: true, updatedAt: null, extra: 1 } }, null)).toBeNull()
    expect(pagePreviewsState(null, null)).toBeNull()
    expect(pagePreviewsState("data", null)).toBeNull()
  })

  test("sends only the switch and names the version it replaces", () => {
    const request = pagePreviewsRequest({ ...PAGE_PREVIEWS_UNLOADED, etag: '"v1"' }, false)
    expect(request).toEqual({
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": '"v1"' },
      body: JSON.stringify({ pagePreviewsToModel: false }),
    })
  })

  test("leaves out If-Match when no version was read", () => {
    expect(pagePreviewsRequest(PAGE_PREVIEWS_UNLOADED, true).headers).toEqual({ "Content-Type": "application/json" })
  })

  test("explains a refused save with fixed text chosen by status", () => {
    expect(pagePreviewsSaveError(412)).toContain("changed since the page loaded")
    expect(pagePreviewsSaveError(428)).toContain("changed since the page loaded")
    expect(pagePreviewsSaveError(403)).toBe("You do not have permission to change this setting.")
    expect(pagePreviewsSaveError(400)).toContain("not valid")
    expect(pagePreviewsSaveError(500)).toBe("The setting could not be saved. Try again.")
  })

  test("confirms the saved state and when it was last changed", () => {
    expect(pagePreviewsSavedMessage(true)).toContain("on")
    expect(pagePreviewsSavedMessage(false)).toContain("off")
    expect(pagePreviewsUpdatedText(null)).toBe("Using the default setting (on).")
    expect(pagePreviewsUpdatedText("2026-12-07T00:00:00.000Z")).toStartWith("Last changed ")
  })
})
