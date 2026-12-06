import { describe, expect, test } from "bun:test"
import type { DraftParts } from "@/context/composer/composer-draft"
import { appendTextToPrompt } from "./voice-transcript"

describe("appendTextToPrompt", () => {
  test("preserves existing multipart prompt text when appending voice transcript", () => {
    const prompt: DraftParts = [
      { type: "text", content: "summarize", start: 0, end: 9 },
      { type: "file", path: "src/a.ts", content: "@src/a.ts", start: 9, end: 18 },
      { type: "text", content: "and compare", start: 18, end: 29 },
      { type: "agent", name: "planner", content: "@planner", start: 29, end: 37 },
    ]

    const next = appendTextToPrompt(prompt, "with risks")

    expect(next).toEqual([
      prompt[0],
      prompt[1],
      prompt[2],
      prompt[3],
      { type: "text", content: " with risks", start: 37, end: 48 },
    ])
  })

  test("merges transcript into trailing text without mutating the original prompt", () => {
    const prompt: DraftParts = [{ type: "text", content: "hello", start: 0, end: 5 }]

    const next = appendTextToPrompt(prompt, "world")

    expect(next).toEqual([{ type: "text", content: "hello world", start: 0, end: 11 }])
    expect(prompt).toEqual([{ type: "text", content: "hello", start: 0, end: 5 }])
  })

  test("ignores blank transcript text", () => {
    const prompt: DraftParts = [{ type: "text", content: "keep", start: 0, end: 4 }]

    expect(appendTextToPrompt(prompt, "   ")).toBe(prompt)
  })
})
