import { describe, expect, it } from "bun:test"
import { CHAT_THREAD_TOP_INSET_PX } from "./chat-thread-layout"

describe("chat thread top inset", () => {
  it("uses the same scroll offset before and after styles load at the default root font size", async () => {
    const css = await Bun.file(new URL("../index.css", import.meta.url)).text()
    const inset = css.match(/--webui-chat-thread-top-inset:\s*([\d.]+)rem;/)
    expect(inset).not.toBeNull()
    expect(Number(inset?.[1]) * 16).toBe(CHAT_THREAD_TOP_INSET_PX)
  })
})
