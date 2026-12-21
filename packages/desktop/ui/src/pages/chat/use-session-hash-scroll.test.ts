import { describe, expect, test } from "bun:test"
import { blockIdFromHash, chatSearchHash, messageIdFromHash } from "./use-session-hash-scroll"

describe("messageIdFromHash", () => {
  test("parses hash with leading #", () => {
    expect(messageIdFromHash("#message-abc123")).toBe("abc123")
  })

  test("parses raw hash fragment", () => {
    expect(messageIdFromHash("message-42")).toBe("42")
  })

  test("round trips a transcript search result without changing ordinary message links", () => {
    const hash = chatSearchHash("message-id", "block-id")
    expect(messageIdFromHash(hash)).toBe("message-id")
    expect(blockIdFromHash(hash)).toBe("block-id")
    expect(blockIdFromHash("#message-42")).toBeUndefined()
  })

  test("ignores non-message anchors", () => {
    expect(messageIdFromHash("#review-panel")).toBeUndefined()
  })
})
