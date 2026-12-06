import { describe, expect, test } from "bun:test"
import type { MessageBlock, SessionMessage } from "@ellmgate-ai/sdk"
import { applyOptimisticAdd, applyOptimisticRemove, userMessageDraft } from "./optimistic"

const prompt = (id: string, sessionId: string, order: number): SessionMessage => ({
  ...userMessageDraft({
    sessionId,
    messageId: id,
    agent: "build",
    model: { providerId: "openai", modelId: "gpt" },
    now: 1,
  }),
  order,
})

const text = (id: string, sessionId: string, messageId: string, order: number): MessageBlock => ({
  id,
  sessionId,
  messageId,
  order,
  type: "text",
  text: id,
})

describe("optimistic reducers", () => {
  test("appends a new prompt after the newest message and stores its blocks by order", () => {
    const sessionId = "sn_1"
    const draft = {
      message: { [sessionId]: [prompt("mg_b", sessionId, 4)] },
      block: {} as Record<string, MessageBlock[] | undefined>,
    }

    applyOptimisticAdd(draft, {
      sessionId,
      message: prompt("mg_a", sessionId, 0),
      blocks: [text("bk_z", sessionId, "mg_a", 1), text("bk_y", sessionId, "mg_a", 0)],
    })

    expect(draft.message[sessionId]?.map((x) => [x.id, x.order])).toEqual([
      ["mg_b", 4],
      ["mg_a", 5],
    ])
    expect(draft.block.mg_a?.map((x) => x.id)).toEqual(["bk_y", "bk_z"])
  })

  test("replaces an existing prompt in place", () => {
    const sessionId = "sn_1"
    const draft = {
      message: { [sessionId]: [prompt("mg_a", sessionId, 2)] },
      block: {} as Record<string, MessageBlock[] | undefined>,
    }
    applyOptimisticAdd(draft, { sessionId, message: prompt("mg_a", sessionId, 0), blocks: [] })
    expect(draft.message[sessionId]?.map((x) => x.order)).toEqual([2])
  })

  test("removes the message and its blocks", () => {
    const sessionId = "sn_1"
    const draft = {
      message: { [sessionId]: [prompt("mg_1", sessionId, 0), prompt("mg_2", sessionId, 1)] },
      block: {
        mg_1: [text("bk_1", sessionId, "mg_1", 0)],
        mg_2: [text("bk_2", sessionId, "mg_2", 0)],
      } as Record<string, MessageBlock[] | undefined>,
    }

    applyOptimisticRemove(draft, { sessionId, messageId: "mg_1" })

    expect(draft.message[sessionId]?.map((x) => x.id)).toEqual(["mg_2"])
    expect(draft.block.mg_1).toBeUndefined()
    expect(draft.block.mg_2).toHaveLength(1)
  })
})
