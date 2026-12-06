import { describe, expect, test } from "bun:test"
import { shellTranscript } from "./tool-transcript"

describe("shellTranscript", () => {
  test("shows only the command when there is no output", () => {
    expect(shellTranscript("ls", "")).toBe("```command\n$ ls\n```")
  })

  test("appends output with ANSI codes removed", () => {
    expect(shellTranscript("echo hi", "\u001b[31mhi\u001b[0m")).toBe("```command\n$ echo hi\n\nhi\n```")
  })
})
