import { describe, expect, it } from "bun:test"
import { SESSION_APPROVAL_REFUSED, sendDecision, type DecisionChoice } from "./approval-decision"
import { EngineRefusalError } from "./engine-v1"
import type { PermissionReply } from "./protocol"

function ports(refuse: (reply: PermissionReply) => Error | undefined) {
  const sent: PermissionReply[] = []
  const informed: string[] = []
  const failed: string[] = []
  return {
    sent,
    informed,
    failed,
    ports: {
      send: async (choice: DecisionChoice) => {
        sent.push(choice.reply)
        const failure = refuse(choice.reply)
        if (failure) throw failure
      },
      inform: (message: string) => void informed.push(message),
      fail: (message: string) => void failed.push(message),
    },
  }
}

describe("sendDecision", () => {
  it("sends the decision once when the engine takes it", async () => {
    const fake = ports(() => undefined)
    await sendDecision({ reply: "allow_once" }, fake.ports)
    expect(fake.sent).toEqual(["allow_once"])
    expect(fake.failed).toEqual([])
  })

  it("allows once and says so when the policy asks every time", async () => {
    const fake = ports((reply) =>
      reply === "allow_always"
        ? new EngineRefusalError(409, "allow_always_not_permitted", "Your administrator requires approval every time")
        : undefined,
    )
    await sendDecision({ reply: "allow_always" }, fake.ports)
    expect(fake.sent).toEqual(["allow_always", "allow_once"])
    expect(fake.informed).toEqual([SESSION_APPROVAL_REFUSED])
  })

  it("reports any other refusal without retrying", async () => {
    const fake = ports(() => new EngineRefusalError(404, "approval_not_pending", "gone"))
    await sendDecision({ reply: "allow_always" }, fake.ports)
    expect(fake.sent).toEqual(["allow_always"])
    expect(fake.failed[0]).toContain("gone")
  })

  it("never turns a denial into an approval", async () => {
    const fake = ports(() => new EngineRefusalError(409, "allow_always_not_permitted", "x"))
    await sendDecision({ reply: "deny" }, fake.ports)
    expect(fake.sent).toEqual(["deny"])
  })
})
