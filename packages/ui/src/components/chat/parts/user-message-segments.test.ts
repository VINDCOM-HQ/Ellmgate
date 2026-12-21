import { describe, expect, it } from "bun:test"
import type { MessageBlock } from "@ellmgate-ai/sdk"
import { mentionsIn, splitAtMentions, typedTextBlock, viewerAttachments } from "./user-message-segments"

const ids = { id: "bk", sessionId: "sn", messageId: "mg", order: 0 }

const textBlock = (text: string, synthetic?: boolean): MessageBlock => ({ ...ids, type: "text", text, synthetic })
const fileBlock = (mediaType: string, at?: { start: number; end: number }): MessageBlock => ({
  ...ids,
  type: "attachment",
  mediaType,
  url: `file:///${mediaType}`,
  origin: at ? { type: "file", path: "a.ts", excerpt: { value: "@a.ts", ...at } } : undefined,
})
const agentBlock = (at?: { start: number; end: number }): MessageBlock => ({
  ...ids,
  type: "agent_mention",
  agentName: "review",
  mention: at ? { value: "@review", ...at } : undefined,
})

describe("splitAtMentions", () => {
  it("returns the whole text when nothing is mentioned", () => {
    expect(splitAtMentions("plain words", [])).toEqual([{ text: "plain words" }])
  })

  it("marks mentions in start order and keeps the text between them", () => {
    const pieces = splitAtMentions("see @a.ts with @review now", [
      { start: 15, end: 22, kind: "agent" },
      { start: 4, end: 9, kind: "file" },
    ])
    expect(pieces).toEqual([
      { text: "see " },
      { text: "@a.ts", type: "file" },
      { text: " with " },
      { text: "@review", type: "agent" },
      { text: " now" },
    ])
  })

  it("skips a mention that overlaps one already placed", () => {
    const pieces = splitAtMentions("@a.ts tail", [
      { start: 0, end: 5, kind: "file" },
      { start: 2, end: 7, kind: "agent" },
    ])
    expect(pieces).toEqual([{ text: "@a.ts", type: "file" }, { text: " tail" }])
  })

  it("ends on a mention without an empty trailing piece", () => {
    expect(splitAtMentions("hi @a.ts", [{ start: 3, end: 8, kind: "file" }])).toEqual([
      { text: "hi " },
      { text: "@a.ts", type: "file" },
    ])
  })
})

describe("user message blocks", () => {
  const blocks = [
    textBlock("generated", true),
    textBlock("typed by the user"),
    fileBlock("image/png"),
    fileBlock("application/pdf", { start: 0, end: 3 }),
    fileBlock("text/plain", { start: 4, end: 9 }),
    fileBlock("text/plain"),
    agentBlock({ start: 10, end: 17 }),
    agentBlock(),
  ]

  it("reads the first text the user typed", () => {
    expect(typedTextBlock(blocks)?.text).toBe("typed by the user")
    expect(typedTextBlock([textBlock("only synthetic", true)])).toBeUndefined()
  })

  it("shows images and PDFs as attachments", () => {
    expect(viewerAttachments(blocks).map((file) => file.mediaType)).toEqual(["image/png", "application/pdf"])
  })

  it("collects mentions only from inline files and agents with a source range", () => {
    expect(mentionsIn(blocks)).toEqual([
      { start: 4, end: 9, kind: "file" },
      { start: 10, end: 17, kind: "agent" },
    ])
  })
})
