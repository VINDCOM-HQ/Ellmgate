import { describe, expect, test } from "bun:test"
import { Eid } from "@ellmgate-ai/util/eid"
import { buildCommandParts } from "./build-command-parts"

describe("buildCommandParts", () => {
  const input = {
    commandName: "frontend-design",
    args: " make it pop ",
    images: [{ mime: "image/png", dataUrl: "data:image/png;base64,Zm9v", filename: "img.png" }],
    sessionId: "sn_1",
    messageId: "mg_1",
  }

  test("renders the compact invocation as the first optimistic block, hidden from the model", () => {
    const { optimisticBlocks, invocationBlockId } = buildCommandParts(input)
    expect(optimisticBlocks[0]).toMatchObject({
      id: invocationBlockId,
      type: "text",
      text: "/frontend-design make it pop",
      ignored: true,
      order: 0,
      sessionId: "sn_1",
      messageId: "mg_1",
    })
    expect(Eid.isEid(invocationBlockId, "block")).toBe(true)
  })

  test("omits trailing space in the invocation when there are no arguments", () => {
    const { optimisticBlocks } = buildCommandParts({ ...input, args: "" })
    expect(optimisticBlocks[0]).toMatchObject({ type: "text", text: "/frontend-design" })
  })

  test("request attachments and optimistic attachments share ids so engine events reconcile", () => {
    const { attachments, optimisticBlocks } = buildCommandParts(input)
    expect(attachments).toHaveLength(1)
    expect(optimisticBlocks).toHaveLength(2)
    expect(optimisticBlocks[1]).toMatchObject({
      id: attachments[0]?.id,
      type: "attachment",
      mediaType: "image/png",
      url: "data:image/png;base64,Zm9v",
      fileName: "img.png",
      order: 1,
      sessionId: "sn_1",
      messageId: "mg_1",
    })
    expect(Eid.isEid(attachments[0]?.id ?? "", "block")).toBe(true)
  })

  test("request attachments carry no session, message or order binding", () => {
    const { attachments } = buildCommandParts(input)
    expect(Object.keys(attachments[0] ?? {}).sort()).toEqual(["fileName", "id", "mediaType", "type", "url"])
  })
})
