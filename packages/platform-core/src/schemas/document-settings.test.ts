import { describe, expect, it } from "bun:test"
import { DocumentSettings } from "./document-settings"

const OPEN: DocumentSettings.PreviewConditions = {
  adminSwitch: true,
  licensed: true,
  attachmentsEnabled: true,
  allowedMimeTypes: [],
  maxFileCount: 10,
}

describe("DocumentSettings.toManaged", () => {
  it("turns page previews on only when every condition holds", () => {
    expect(DocumentSettings.toManaged(OPEN)).toEqual({ pagePreviewsToModel: true })
    expect(DocumentSettings.toManaged({ ...OPEN, allowedMimeTypes: ["image/png", "application/pdf"] })).toEqual({
      pagePreviewsToModel: true,
    })
  })

  it.each([
    ["the administrator turned previews off", { adminSwitch: false }],
    ["the licence does not grant document rendering", { licensed: false }],
    ["attachments are turned off", { attachmentsEnabled: false }],
    ["PNG is not an allowed attachment type", { allowedMimeTypes: ["application/pdf"] }],
    ["fewer files than preview pages are allowed", { maxFileCount: 3 }],
  ])("sends nothing when %s", (_label, change) => {
    expect(DocumentSettings.toManaged({ ...OPEN, ...change })).toBeUndefined()
  })
})

describe("DocumentSettings schemas", () => {
  it("accepts a boolean and nothing else in the managed section", () => {
    expect(DocumentSettings.Managed.safeParse({ pagePreviewsToModel: true }).success).toBe(true)
    expect(DocumentSettings.Managed.safeParse({ pagePreviewsToModel: "yes" }).success).toBe(false)
    expect(DocumentSettings.Managed.safeParse({ pagePreviewsToModel: true, maxPages: 4 }).success).toBe(false)
  })

  it("refuses an update without a boolean", () => {
    expect(DocumentSettings.Update.safeParse({ pagePreviewsToModel: "yes" }).success).toBe(false)
    expect(DocumentSettings.Update.safeParse({}).success).toBe(false)
  })

  it("shows previews on by default before anything is saved", () => {
    expect(DocumentSettings.UNCONFIGURED).toEqual({ pagePreviewsToModel: true, updatedAt: null })
  })
})
