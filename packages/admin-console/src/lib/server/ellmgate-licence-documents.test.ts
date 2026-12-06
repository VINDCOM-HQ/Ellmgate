import { describe, expect, it } from "bun:test"
import { ELLMGATE_SOFTWARE_LICENCE_MODEL, loadEllmgateLicenceDocuments } from "./ellmgate-licence-documents"

describe("ellmgate-licence-documents", () => {
  it("loads sustainable use and enterprise licence markdown", async () => {
    const documents = await loadEllmgateLicenceDocuments()
    expect(documents).toHaveLength(2)
    expect(documents.map((document) => document.id)).toEqual(["sustainable_use", "enterprise"])
    for (const document of documents) {
      expect(document.markdown.length).toBeGreaterThan(500)
      expect(document.title.length).toBeGreaterThan(0)
      expect(document.publicPath.startsWith("/legal/")).toBe(true)
    }
  })

  it("includes fair-code model guidance", () => {
    expect(ELLMGATE_SOFTWARE_LICENCE_MODEL.modelName).toBe("Fair-code")
    expect(ELLMGATE_SOFTWARE_LICENCE_MODEL.allowedUses.length).toBeGreaterThan(0)
    expect(ELLMGATE_SOFTWARE_LICENCE_MODEL.restrictedUses.length).toBeGreaterThan(0)
  })
})
