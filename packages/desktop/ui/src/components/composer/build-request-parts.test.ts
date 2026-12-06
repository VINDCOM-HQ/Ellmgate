import { describe, expect, test } from "bun:test"
import { Eid } from "@ellmgate-ai/util/eid"
import type { DraftParts } from "@/context/composer/composer-draft"
import { buildRequestParts } from "./build-request-parts"

describe("buildRequestParts", () => {
  test("builds v1 request blocks and optimistic blocks with EID ids", () => {
    const prompt: DraftParts = [
      { type: "text", content: "hello", start: 0, end: 5 },
      {
        type: "file",
        path: "src/foo.ts",
        content: "@src/foo.ts",
        start: 5,
        end: 16,
        selection: { startLine: 4, startChar: 1, endLine: 6, endChar: 1 },
      },
      { type: "agent", name: "planner", content: "@planner", start: 16, end: 24 },
    ]

    const result = buildRequestParts({
      prompt,
      context: [{ key: "ctx:1", type: "file", path: "src/bar.ts", comment: "check this" }],
      images: [
        { type: "image", id: "img_1", filename: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,AAA" },
      ],
      media: [],
      text: "hello @src/foo.ts @planner",
      messageId: "mg_1",
      sessionId: "sn_1",
      sessionDirectory: "/repo",
    })

    expect(result.requestBlocks[0]?.type).toBe("text")
    expect(result.requestBlocks.every((block) => Eid.isEid(block.id, "block"))).toBe(true)
    expect(result.requestBlocks.some((block) => block.type === "agent_mention" && block.agentName === "planner")).toBe(
      true,
    )
    const file = result.requestBlocks.find(
      (block) => block.type === "attachment" && block.url.startsWith("file:///repo/src/foo.ts"),
    )
    expect(file).toMatchObject({
      origin: { type: "file", path: "/repo/src/foo.ts", excerpt: { value: "@src/foo.ts", start: 5, end: 16 } },
    })
    expect(result.requestBlocks.some((block) => block.type === "text" && block.synthetic)).toBe(true)

    expect(result.optimisticBlocks).toHaveLength(result.requestBlocks.length)
    expect(result.optimisticBlocks.map((block) => block.order)).toEqual(result.requestBlocks.map((_, index) => index))
    expect(result.optimisticBlocks.every((block) => block.sessionId === "sn_1" && block.messageId === "mg_1")).toBe(
      true,
    )
  })

  test("deduplicates context files when prompt already includes same path", () => {
    const prompt: DraftParts = [{ type: "file", path: "src/foo.ts", content: "@src/foo.ts", start: 0, end: 11 }]

    const result = buildRequestParts({
      prompt,
      context: [
        { key: "ctx:dup", type: "file", path: "src/foo.ts" },
        { key: "ctx:comment", type: "file", path: "src/foo.ts", comment: "focus here" },
      ],
      images: [],
      media: [],
      text: "@src/foo.ts",
      messageId: "mg_2",
      sessionId: "sn_2",
      sessionDirectory: "/repo",
    })

    const fooFiles = result.requestBlocks.filter(
      (block) => block.type === "attachment" && block.url.startsWith("file:///repo/src/foo.ts"),
    )
    const synthetic = result.requestBlocks.filter((block) => block.type === "text" && block.synthetic)

    expect(fooFiles).toHaveLength(2)
    expect(synthetic).toHaveLength(1)
  })
})
