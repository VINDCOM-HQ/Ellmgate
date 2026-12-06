import { describe, expect, it } from "bun:test"
import type { ThreadBlock } from "@/types/chat-thread"
import { markdownSourceFromParts, supplementaryPartLines } from "./message-text"

const text = (id: string, value: string): ThreadBlock => ({
  id,
  sessionId: "s",
  messageId: "m",
  type: "text",
  text: value,
})

const file: ThreadBlock = {
  id: "f",
  sessionId: "s",
  messageId: "m",
  type: "file",
  mime: "image/png",
  filename: "a.png",
  url: "data:...",
}

describe("supplementaryPartLines", () => {
  it("has no line for text blocks", () => {
    expect(supplementaryPartLines([text("1", "hello")])).toEqual([])
  })

  it("keeps file attachment lines", () => {
    expect(supplementaryPartLines([file])).toEqual(["File: a.png"])
  })

  it("names an unnamed file as an attachment", () => {
    expect(supplementaryPartLines([{ ...file, filename: undefined }])).toEqual(["File: attachment"])
  })
})

describe("markdownSourceFromParts", () => {
  it("joins non-blank text blocks and skips files", () => {
    expect(markdownSourceFromParts([text("1", "one"), text("2", "  "), file, text("3", "two")])).toBe("one\n\ntwo")
  })
})
