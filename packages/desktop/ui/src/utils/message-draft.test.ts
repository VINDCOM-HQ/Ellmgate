import { describe, expect, test } from "bun:test"
import type { MessageBlock } from "@ellmgate-ai/sdk"
import { draftFromMessageBlocks, lineRangeFromUrl, relativeTo, weaveMentions } from "./message-draft"

const ids = { sessionId: "s", messageId: "m", order: 0 }

const text = (id: string, value: string, extra: { synthetic?: boolean; ignored?: boolean } = {}): MessageBlock => ({
  id,
  type: "text",
  text: value,
  ...extra,
  ...ids,
})

const fileMention = (id: string, value: string, start: number, path: string, url = `file://${path}`): MessageBlock => ({
  id,
  type: "attachment",
  mediaType: "text/plain",
  url,
  origin: { type: "file", path, excerpt: { value, start, end: start + value.length } },
  ...ids,
})

describe("lineRangeFromUrl", () => {
  test("reads start and end query params", () => {
    expect(lineRangeFromUrl("file:///a.ts?start=4&end=8")).toEqual({
      startLine: 4,
      endLine: 8,
      startChar: 0,
      endChar: 0,
    })
  })

  test("returns undefined without a query or with non-numeric values", () => {
    expect(lineRangeFromUrl("file:///a.ts")).toBeUndefined()
    expect(lineRangeFromUrl("file:///a.ts?start=x&end=2")).toBeUndefined()
  })
})

describe("relativeTo", () => {
  test("strips the directory prefix with or without a trailing slash", () => {
    expect(relativeTo("/repo", "/repo/src/a.ts")).toBe("src/a.ts")
    expect(relativeTo("/repo/", "/repo/src/a.ts")).toBe("src/a.ts")
    expect(relativeTo(undefined, "/repo/a")).toBe("/repo/a")
    expect(relativeTo("/repo", "/other/a")).toBe("/other/a")
  })
})

describe("weaveMentions", () => {
  test("relocates a mention whose offsets drifted", () => {
    const woven = weaveMentions("look at @a.ts now", [{ kind: "file", at: 0, until: 5, label: "@a.ts", path: "a.ts" }])
    expect(woven.map((part) => part.type)).toEqual(["text", "file", "text"])
    expect(woven[1]).toMatchObject({ start: 8, end: 13, content: "@a.ts" })
  })

  test("drops mentions that cannot be found and returns an empty prompt for empty text", () => {
    expect(weaveMentions("", [{ kind: "agent", at: 0, until: 3, label: "@x", agent: "x" }])).toEqual([
      { type: "text", content: "", start: 0, end: 0 },
    ])
  })
})

describe("draftFromMessageBlocks", () => {
  test("uses the longest user-authored text block", () => {
    const parts = [
      text("1", "short"),
      text("2", "a much longer synthetic", { synthetic: true }),
      text("3", "longer one"),
    ]
    expect(draftFromMessageBlocks(parts)).toEqual([{ type: "text", content: "longer one", start: 0, end: 10 }])
  })

  test("restores file and agent mentions with relative paths and selections", () => {
    const body = "ask @scout about @src/a.ts"
    const parts: MessageBlock[] = [
      text("1", body),
      { id: "2", type: "agent_mention", agentName: "scout", mention: { value: "@scout", start: 4, end: 10 }, ...ids },
      fileMention("3", "@src/a.ts", 17, "/repo/src/a.ts", "file:///repo/src/a.ts?start=2&end=5"),
    ]
    const prompt = draftFromMessageBlocks(parts, { directory: "/repo" })
    expect(prompt).toEqual([
      { type: "text", content: "ask ", start: 0, end: 4 },
      { type: "agent", name: "scout", content: "@scout", start: 4, end: 10 },
      { type: "text", content: " about ", start: 10, end: 17 },
      {
        type: "file",
        path: "src/a.ts",
        content: "@src/a.ts",
        start: 17,
        end: 26,
        selection: { startLine: 2, endLine: 5, startChar: 0, endChar: 0 },
      },
    ])
  })

  test("uses the origin path when the label has no @ prefix", () => {
    const parts = [text("1", "open main"), fileMention("2", "main", 5, "/repo/main.ts")]
    const prompt = draftFromMessageBlocks(parts, { directory: "/repo" })
    expect(prompt[1]).toMatchObject({ type: "file", path: "main.ts" })
  })

  test("appends data URL files as image attachments", () => {
    const parts: MessageBlock[] = [
      text("1", "hi"),
      { id: "img", type: "attachment", mediaType: "image/png", url: "data:image/png;base64,AA", ...ids },
      { id: "remote", type: "attachment", mediaType: "image/png", url: "https://x/y.png", ...ids },
    ]
    expect(draftFromMessageBlocks(parts, { attachmentName: "pasted" })).toEqual([
      { type: "text", content: "hi", start: 0, end: 2 },
      { type: "image", id: "img", filename: "pasted", mime: "image/png", dataUrl: "data:image/png;base64,AA" },
    ])
  })
})
