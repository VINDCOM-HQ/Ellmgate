import { describe, expect, test } from "bun:test"
import { carriesFiles, classifyPaste, isAcceptedAttachmentType } from "./attachment-rules"

describe("attachment rules", () => {
  test("accepts common images and pdf only", () => {
    expect(isAcceptedAttachmentType("image/png")).toBe(true)
    expect(isAcceptedAttachmentType("application/pdf")).toBe(true)
    expect(isAcceptedAttachmentType("image/svg+xml")).toBe(false)
    expect(isAcceptedAttachmentType("text/plain")).toBe(false)
  })

  test("classifyPaste prefers accepted files, flags unsupported files, else falls back to text", () => {
    const png = { kind: "file", type: "image/png" }
    const zip = { kind: "file", type: "application/zip" }
    const plain = { kind: "string", type: "text/plain" }
    expect(classifyPaste([zip, png, plain])).toEqual({ kind: "attach", entries: [png] })
    expect(classifyPaste([zip, plain])).toEqual({ kind: "unsupported" })
    expect(classifyPaste([plain])).toEqual({ kind: "text" })
  })

  test("carriesFiles checks the drag payload types", () => {
    expect(carriesFiles(["text/plain", "Files"])).toBe(true)
    expect(carriesFiles(["text/plain"])).toBe(false)
    expect(carriesFiles(undefined)).toBe(false)
  })
})
