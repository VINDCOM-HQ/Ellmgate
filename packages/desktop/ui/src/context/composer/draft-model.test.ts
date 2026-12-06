import { describe, expect, test } from "bun:test"
import {
  BLANK_DRAFT,
  contextItemKey,
  cloneDraft,
  blankDraft,
  sameDraft,
  promptText,
  sameSelection,
  type DraftParts,
} from "./draft-model"

const selection = { startLine: 3, endLine: 9, startChar: 0, endChar: 4 }

describe("prompt model", () => {
  test("emptyPrompt matches the default and returns a fresh array", () => {
    const first = blankDraft()
    expect(sameDraft(first, BLANK_DRAFT)).toBe(true)
    expect(first).not.toBe(blankDraft())
  })

  test("sameSelection compares all four coordinates", () => {
    expect(sameSelection(undefined, undefined)).toBe(true)
    expect(sameSelection(selection, undefined)).toBe(false)
    expect(sameSelection(selection, { ...selection })).toBe(true)
    expect(sameSelection(selection, { ...selection, endChar: 5 })).toBe(false)
  })

  test("isPromptEqual compares the identity fields of each part kind", () => {
    const base: DraftParts = [
      { type: "text", content: "hi ", start: 0, end: 3 },
      { type: "file", path: "a.ts", content: "@a.ts", start: 3, end: 8, selection },
      { type: "agent", name: "scout", content: "@scout", start: 8, end: 14 },
      { type: "image", id: "i1", filename: "x.png", mime: "image/png", dataUrl: "data:" },
      { type: "media", id: "m1", filename: "x.webm", mime: "audio/webm", dataUrl: "data:" },
    ]
    expect(sameDraft(base, cloneDraft(base))).toBe(true)
    expect(sameDraft(base, base.slice(0, 4))).toBe(false)
    expect(
      sameDraft(
        base,
        base.map((part) => (part.type === "media" ? { ...part, id: "m2" } : part)),
      ),
    ).toBe(false)
    expect(
      sameDraft(
        base,
        base.map((part) => (part.type === "file" ? { ...part, selection: undefined } : part)),
      ),
    ).toBe(false)
    expect(
      sameDraft(
        base,
        base.map((part) => (part.type === "agent" ? { ...part, name: "other" } : part)),
      ),
    ).toBe(false)
  })

  test("text positions are ignored by equality", () => {
    expect(
      sameDraft([{ type: "text", content: "a", start: 0, end: 1 }], [{ type: "text", content: "a", start: 5, end: 9 }]),
    ).toBe(true)
  })

  test("copyPrompt deep-copies file selections", () => {
    const source: DraftParts = [{ type: "file", path: "a", content: "@a", start: 0, end: 2, selection }]
    const copy = cloneDraft(source)
    expect(copy[0]).not.toBe(source[0])
    const copied = copy[0]
    expect(copied.type === "file" && copied.selection).not.toBe(selection)
    expect(copy).toEqual(source)
  })

  test("promptText joins inline content and skips attachments", () => {
    expect(
      promptText([
        { type: "text", content: "see ", start: 0, end: 4 },
        { type: "file", path: "b", content: "@b", start: 4, end: 6 },
        { type: "image", id: "i", filename: "f", mime: "image/png", dataUrl: "data:" },
      ]),
    ).toBe("see @b")
  })

  test("contextItemKey is stable for persisted drafts", () => {
    expect(contextItemKey({ type: "file", path: "src/a.ts" })).toBe("file:src/a.ts:undefined:undefined")
    expect(contextItemKey({ type: "file", path: "a", selection })).toBe("file:a:3:9")
    expect(contextItemKey({ type: "file", path: "a", commentID: "c1", comment: "x" })).toBe(
      "file:a:undefined:undefined:c=c1",
    )
    expect(contextItemKey({ type: "file", path: "a", comment: "   " })).toBe("file:a:undefined:undefined")
    const hashed = contextItemKey({ type: "file", path: "a", comment: " fix this " })
    expect(hashed).toBe(contextItemKey({ type: "file", path: "a", comment: "fix this" }))
    expect(hashed.startsWith("file:a:undefined:undefined:c=")).toBe(true)
    expect(hashed.length).toBeLessThanOrEqual("file:a:undefined:undefined:c=".length + 8)
  })
})
