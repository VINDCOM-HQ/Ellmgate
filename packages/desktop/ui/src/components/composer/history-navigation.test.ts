import { describe, expect, test } from "bun:test"
import type { DraftParts } from "@/context/composer/composer-draft"
import { navigatePromptHistory, prependHistoryEntry } from "./history"

const text = (value: string): DraftParts => [{ type: "text", content: value, start: 0, end: value.length }]
const image: DraftParts = [
  { type: "text", content: "", start: 0, end: 0 },
  { type: "image", id: "i", filename: "a.png", mime: "image/png", dataUrl: "data:" },
]

describe("prompt history navigation edges", () => {
  test("up does nothing when history is empty or already at the oldest entry", () => {
    const empty = navigatePromptHistory({
      direction: "up",
      entries: [],
      historyIndex: -1,
      currentPrompt: text("x"),
      savedPrompt: null,
    })
    expect(empty.handled).toBe(false)
    const oldest = navigatePromptHistory({
      direction: "up",
      entries: [text("a"), text("b")],
      historyIndex: 1,
      currentPrompt: text("b"),
      savedPrompt: text("draft"),
    })
    expect(oldest).toEqual({ handled: false, historyIndex: 1, savedPrompt: text("draft") })
  })

  test("up walks to older entries keeping the saved draft", () => {
    const result = navigatePromptHistory({
      direction: "up",
      entries: [text("a"), text("b")],
      historyIndex: 0,
      currentPrompt: text("a"),
      savedPrompt: text("draft"),
    })
    expect(result).toEqual({
      handled: true,
      historyIndex: 1,
      savedPrompt: text("draft"),
      prompt: text("b"),
      cursor: "start",
    })
  })

  test("down from a middle entry moves newer and places the cursor at the end", () => {
    const result = navigatePromptHistory({
      direction: "down",
      entries: [text("a"), text("b")],
      historyIndex: 1,
      currentPrompt: text("b"),
      savedPrompt: null,
    })
    expect(result).toMatchObject({ handled: true, historyIndex: 0, prompt: text("a"), cursor: "end" })
  })

  test("down from the newest entry without a saved draft yields an empty prompt", () => {
    const result = navigatePromptHistory({
      direction: "down",
      entries: [text("a")],
      historyIndex: 0,
      currentPrompt: text("a"),
      savedPrompt: null,
    })
    expect(result).toMatchObject({ handled: true, historyIndex: -1, savedPrompt: null, prompt: text("") })
  })

  test("down outside history is not handled", () => {
    const result = navigatePromptHistory({
      direction: "down",
      entries: [text("a")],
      historyIndex: -1,
      currentPrompt: text("x"),
      savedPrompt: null,
    })
    expect(result.handled).toBe(false)
  })

  test("prependHistoryEntry keeps image-only prompts and caps the list", () => {
    expect(prependHistoryEntry([], image)).toHaveLength(1)
    const capped = prependHistoryEntry([text("b"), text("c")], text("a"), 2)
    expect(capped).toEqual([text("a"), text("b")])
  })
})
