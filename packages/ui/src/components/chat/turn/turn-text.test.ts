import { describe, expect, test } from "bun:test"
import type { MessageBlock } from "@ellmgate-ai/sdk"
import { clip, formatTokens, readableError, statusForBlock } from "./turn-text"

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key)

describe("readableError", () => {
  test("returns plain errors untouched", () => {
    expect(readableError("Error: timed out")).toBe("Error: timed out")
  })

  test("reads a nested provider error", () => {
    expect(readableError('Error: {"error":{"type":"rate_limit","message":"slow down"}}')).toBe("rate_limit: slow down")
  })

  test("falls back to a code when there is no message", () => {
    expect(readableError('{"error":{"code":"E42"}}')).toBe("E42")
  })

  test("reads a top-level message or error string", () => {
    expect(readableError('{"message":"bad input"}')).toBe("bad input")
    expect(readableError('{"error":"denied"}')).toBe("denied")
  })

  test("finds JSON embedded in surrounding text", () => {
    expect(readableError('Request failed: {"message":"nope"} (500)')).toBe("nope")
  })

  test("decodes doubly encoded JSON", () => {
    expect(readableError(JSON.stringify(JSON.stringify({ message: "inner" })))).toBe("inner")
  })
})

describe("statusForBlock", () => {
  const tool = (name: string) => ({ type: "tool_call", toolName: name }) as MessageBlock
  test("maps tools to activity labels", () => {
    expect(statusForBlock(tool("grep"), t)).toBe("kit.progress.searchingCode")
    expect(statusForBlock(tool("bash"), t)).toBe("kit.progress.shell")
    expect(statusForBlock(tool("custom_mcp"), t)).toBeUndefined()
  })

  test("uses a bold reasoning lead as the topic", () => {
    const block = { type: "reasoning", text: "  **Plan the fix** then act" } as MessageBlock
    expect(statusForBlock(block, t)).toBe('kit.progress.thinkingAbout:{"topic":"Plan the fix"}')
  })

  test("labels text output", () => {
    expect(statusForBlock({ type: "text", text: "x" } as MessageBlock, t)).toBe("kit.progress.starting")
  })
})

describe("formatting", () => {
  test("formats token counts", () => {
    expect(formatTokens(950)).toBe("950 tokens")
    expect(formatTokens(12_345)).toBe("12.3k tokens")
  })

  test("clips long text", () => {
    expect(clip("abcdef", 3)).toBe("abc...")
    expect(clip("abc", 3)).toBe("abc")
  })
})
