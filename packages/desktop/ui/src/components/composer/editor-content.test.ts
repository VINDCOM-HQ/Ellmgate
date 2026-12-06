import { describe, expect, test } from "bun:test"
import type { DraftParts } from "@/context/composer/composer-draft"
import { GHOST_ATTR } from "./editor-dom"
import { buildMentionChip, isEditorNormalized, readDraftFromEditor, renderDraftInto } from "./editor-content"

const sample: DraftParts = [
  { type: "text", content: "read ", start: 0, end: 5 },
  { type: "file", path: "src/a.ts", content: "@src/a.ts", start: 5, end: 14 },
  { type: "text", content: " with\n", start: 14, end: 20 },
  { type: "agent", name: "scout", content: "@scout", start: 20, end: 26 },
]

describe("editor content", () => {
  test("a mention chip carries the mention identity as data attributes", () => {
    const file = buildMentionChip({ type: "file", path: "a.ts", content: "@a.ts", start: 0, end: 5 })
    expect(file.getAttribute("data-type")).toBe("file")
    expect(file.getAttribute("data-path")).toBe("a.ts")
    expect(file.getAttribute("contenteditable")).toBe("false")
    expect(file.textContent).toBe("@a.ts")
    expect(file.style.userSelect).toBe("text")
    expect(file.style.cursor).toBe("default")
    const agent = buildMentionChip({ type: "agent", name: "scout", content: "@scout", start: 0, end: 6 })
    expect(agent.getAttribute("data-name")).toBe("scout")
  })

  test("render then read round-trips text, chips and newlines", () => {
    const editor = document.createElement("div")
    renderDraftInto(editor, sample, "")
    expect(readDraftFromEditor(editor)).toEqual(sample)
    expect(isEditorNormalized(editor)).toBe(true)
  })

  test("rendering skips attachments and appends the interim ghost which reading ignores", () => {
    const editor = document.createElement("div")
    renderDraftInto(
      editor,
      [
        { type: "text", content: "hi", start: 0, end: 2 },
        { type: "image", id: "i", filename: "a.png", mime: "image/png", dataUrl: "data:" },
      ],
      "there",
    )
    expect(editor.querySelector(`[${GHOST_ATTR}]`)).not.toBeNull()
    expect(readDraftFromEditor(editor)).toEqual([{ type: "text", content: "hi", start: 0, end: 2 }])
  })

  test("browser-inserted block wrappers read as separate lines", () => {
    const editor = document.createElement("div")
    const first = document.createElement("div")
    first.textContent = "one"
    const second = document.createElement("div")
    second.textContent = "two"
    editor.append(first, second)
    expect(readDraftFromEditor(editor)).toEqual([{ type: "text", content: "one\ntwo", start: 0, end: 7 }])
    expect(isEditorNormalized(editor)).toBe(false)
  })

  test("an empty editor reads as the empty prompt", () => {
    expect(readDraftFromEditor(document.createElement("div"))).toEqual([
      { type: "text", content: "", start: 0, end: 0 },
    ])
  })

  test("normalization rejects stray placeholders", () => {
    const editor = document.createElement("div")
    editor.append(document.createTextNode("a\u200B"))
    expect(isEditorNormalized(editor)).toBe(false)
    const leading = document.createElement("div")
    leading.append(document.createTextNode("\u200B"), document.createElement("br"))
    expect(isEditorNormalized(leading)).toBe(true)
    const floating = document.createElement("div")
    floating.append(document.createTextNode("x"), document.createTextNode("\u200B"), document.createElement("br"))
    expect(isEditorNormalized(floating)).toBe(false)
  })
})
