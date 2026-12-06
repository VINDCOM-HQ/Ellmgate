import { describe, expect, it } from "bun:test"
import {
  filesToPromptParts,
  inferMime,
  mimeAllowed,
  validateStagedFiles,
  WEBUI_MAX_ATTACHMENTS,
  WEBUI_MAX_FILE_BYTES,
} from "./prompt-attachments"

describe("prompt-attachments", () => {
  it("mimeAllowed accepts text, images, pdf", () => {
    expect(mimeAllowed("text/plain")).toBe(true)
    expect(mimeAllowed("image/png")).toBe(true)
    expect(mimeAllowed("application/pdf")).toBe(true)
    expect(mimeAllowed("application/zip")).toBe(false)
    expect(mimeAllowed("image/svg+xml")).toBe(false)
  })

  it("inferMime maps extension when type empty", () => {
    const png = new File([], "x.png", { type: "" })
    expect(inferMime(png)).toBe("image/png")
    const pdf = new File([], "doc.pdf", { type: "" })
    expect(inferMime(pdf)).toBe("application/pdf")
  })

  it("validateStagedFiles rejects too many files", () => {
    const files = Array.from(
      { length: WEBUI_MAX_ATTACHMENTS + 1 },
      (_, i) => new File(["a"], `f${i}.txt`, { type: "text/plain" }),
    )
    const r = validateStagedFiles(files)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain("At most")
  })

  it("validateStagedFiles rejects oversized file", () => {
    const big = new File([new Uint8Array(WEBUI_MAX_FILE_BYTES + 1)], "big.bin", { type: "application/pdf" })
    const r = validateStagedFiles([big])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain("too large")
  })

  it("filesToPromptParts inlines text/plain as a text part", async () => {
    const f = new File(["hello"], "note.txt", { type: "text/plain" })
    const r = await filesToPromptParts([f])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.parts).toHaveLength(1)
    const p = r.parts[0]!
    expect(p.type).toBe("text")
    if (p.type === "text") expect(p.text).toContain("[note.txt]")
  })

  it("filesToPromptParts uses file part for png", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const f = new File([bytes], "x.png", { type: "image/png" })
    const r = await filesToPromptParts([f])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.parts).toHaveLength(1)
    const p = r.parts[0]!
    expect(p.type).toBe("file")
    if (p.type === "file") {
      expect(p.mime).toBe("image/png")
      expect(p.filename).toBe("x.png")
      expect(p.url.startsWith("data:image/png;base64,")).toBe(true)
    }
  })
})
