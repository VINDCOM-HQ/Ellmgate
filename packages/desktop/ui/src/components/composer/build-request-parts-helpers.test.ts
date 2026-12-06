import { describe, expect, test } from "bun:test"
import {
  buildRequestParts,
  commentInstruction,
  describeCommentTarget,
  fileUrl,
  resolveInDirectory,
} from "./build-request-parts"

describe("request block helpers", () => {
  test("resolveInDirectory keeps absolute paths and joins relative ones once", () => {
    expect(resolveInDirectory("/repo", "/abs/a.ts")).toBe("/abs/a.ts")
    expect(resolveInDirectory("/repo", "src/a.ts")).toBe("/repo/src/a.ts")
    expect(resolveInDirectory("/repo/", "src/a.ts")).toBe("/repo/src/a.ts")
    expect(resolveInDirectory("/", "a.ts")).toBe("/a.ts")
  })

  test("fileUrl encodes each segment and appends the line range", () => {
    expect(fileUrl("/repo/my file#1.ts")).toBe("file:///repo/my%20file%231.ts")
    expect(fileUrl("/a.ts", { startLine: 2, endLine: 7, startChar: 0, endChar: 0 })).toBe("file:///a.ts?start=2&end=7")
  })

  test("describeCommentTarget handles whole files, single lines and reversed ranges", () => {
    expect(describeCommentTarget(undefined)).toBe("this file")
    expect(describeCommentTarget({ startLine: 4, endLine: 4, startChar: 0, endChar: 0 })).toBe("line 4")
    expect(describeCommentTarget({ startLine: 9, endLine: 3, startChar: 0, endChar: 0 })).toBe("lines 3 through 9")
  })

  test("commentInstruction names the path and comment", () => {
    expect(commentInstruction("a.ts", undefined, "tidy")).toBe(
      "The user made the following comment regarding this file of a.ts: tidy",
    )
  })

  test("request order is text, mentioned files, context, agents, then attachments", () => {
    const { requestBlocks } = buildRequestParts({
      prompt: [
        { type: "agent", name: "scout", content: "@scout", start: 0, end: 6 },
        { type: "file", path: "a.ts", content: "@a.ts", start: 6, end: 11 },
      ],
      context: [{ key: "k", type: "file", path: "b.ts" }],
      images: [{ type: "image", id: "i", filename: "x.png", mime: "image/png", dataUrl: "data:i" }],
      media: [{ type: "media", id: "m", filename: "x.webm", mime: "audio/webm", dataUrl: "data:m" }],
      text: "@scout@a.ts",
      messageId: "mg",
      sessionId: "sn",
      sessionDirectory: "/r",
    })
    expect(requestBlocks.map((block) => (block.type === "attachment" ? block.url : block.type))).toEqual([
      "text",
      "file:///r/a.ts",
      "file:///r/b.ts",
      "agent_mention",
      "data:i",
      "data:m",
    ])
  })
})
