import { describe, expect, it } from "bun:test"
import prompt from "../../../../packages/sdk/contract/v1/fixtures/SessionMessage.prompt.json"
import reply from "../../../../packages/sdk/contract/v1/fixtures/SessionMessage.reply.json"
import { snapshotToMessages, upsertMessage } from "./transcript-map"

describe("message times", () => {
  it("keeps when each message was created, in milliseconds", () => {
    const [first, second] = snapshotToMessages([prompt, reply])
    expect(first.createdAt).toBe(Date.parse(prompt.createdAt))
    expect(second.createdAt).toBe(Date.parse(reply.createdAt))
  })

  it("takes the time from a live message and leaves it out when the engine sends none or a bad one", () => {
    const [live] = upsertMessage([], reply)
    expect(live.createdAt).toBe(Date.parse(reply.createdAt))
    const [kept] = upsertMessage([live], { ...reply, createdAt: undefined })
    expect(kept.createdAt).toBe(Date.parse(reply.createdAt))
    expect(snapshotToMessages([{ ...prompt, createdAt: "soon" }])[0].createdAt).toBeUndefined()
  })
})
