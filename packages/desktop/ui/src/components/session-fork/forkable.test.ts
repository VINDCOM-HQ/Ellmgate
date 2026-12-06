import { describe, expect, test } from "bun:test"
import { timestampMillis, timestampOf } from "@ellmgate-ai/sdk"
import { PREVIEW_LENGTH, forkPoints, promptText } from "./forkable"

const message = (id: string, role: string, created: number) => ({ id, role, createdAt: timestampOf(created) })

describe("promptText", () => {
  test("uses the first real text part", () => {
    expect(
      promptText([
        { type: "file" },
        { type: "text", text: "hidden", synthetic: true },
        { type: "text", text: "ignored", ignored: true },
        { type: "text", text: "real" },
      ]),
    ).toBe("real")
    expect(promptText([{ type: "tool" }])).toBeUndefined()
  })
})

describe("forkPoints", () => {
  test("lists user prompts newest first with flattened, truncated text", () => {
    const parts: Record<string, Array<{ type: string; text?: string }>> = {
      u1: [{ type: "text", text: "first\nline" }],
      a1: [{ type: "text", text: "assistant" }],
      u2: [{ type: "text", text: "x".repeat(PREVIEW_LENGTH + 20) }],
      u3: [{ type: "file" }],
    }
    const points = forkPoints(
      [message("u1", "user", 1), message("a1", "assistant", 2), message("u2", "user", 3), message("u3", "user", 4)],
      (id) => parts[id] ?? [],
      (created) => `t${timestampMillis(created)}`,
    )
    expect(points.map((point) => point.id)).toEqual(["u2", "u1"])
    expect(points[0]?.text).toHaveLength(PREVIEW_LENGTH)
    expect(points[1]).toEqual({ id: "u1", text: "first line", time: "t1" })
  })
})
