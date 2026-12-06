import { describe, expect, it } from "bun:test"
import { CHAT_THREAD_TOP_INSET_PX } from "./chat-thread-layout"

describe("CHAT_THREAD_TOP_INSET_PX", () => {
  it("matches 5rem at default root font size", () => {
    expect(CHAT_THREAD_TOP_INSET_PX).toBe(80)
  })
})
