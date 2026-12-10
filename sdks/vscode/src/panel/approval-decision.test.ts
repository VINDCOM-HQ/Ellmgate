import { describe, expect, it } from "bun:test"
import * as decisionModule from "./approval-decision"
import { sendDecision, type DecisionChoice } from "./approval-decision"
import { EngineRefusalError } from "./engine-v1"
import type { PermissionReply } from "./protocol"

function ports(
  refuse: (reply: PermissionReply) => Error | undefined,
  answerAgain: DecisionChoice = { reply: "allow_once" },
) {
  const sent: PermissionReply[] = []
  const failed: string[] = []
  const reprompts: number[] = []
  return {
    sent,
    failed,
    reprompts,
    ports: {
      send: async (choice: DecisionChoice) => {
        sent.push(choice.reply)
        const failure = refuse(choice.reply)
        if (failure) throw failure
      },
      reprompt: async () => {
        reprompts.push(reprompts.length + 1)
        return answerAgain
      },
      fail: (message: string) => void failed.push(message),
    },
  }
}

const sessionRefusal = (reply: PermissionReply) =>
  reply === "allow_always"
    ? new EngineRefusalError(409, "allow_always_not_permitted", "Your administrator requires approval every time")
    : undefined

describe("sendDecision", () => {
  it("sends the decision once when the engine takes it", async () => {
    const fake = ports(() => undefined)
    await sendDecision({ reply: "allow_once" }, fake.ports)
    expect(fake.sent).toEqual(["allow_once"])
    expect(fake.failed).toEqual([])
    expect(fake.reprompts).toEqual([])
  })

  it("asks again without the session option, and says nothing, when an older engine refuses a session approval", async () => {
    const fake = ports(sessionRefusal)
    await sendDecision({ reply: "allow_always" }, fake.ports)
    expect(fake.reprompts).toEqual([1])
    expect(fake.sent).toEqual(["allow_always", "allow_once"])
    expect(fake.failed).toEqual([])
  })

  it("sends the person's second answer, including a denial", async () => {
    const fake = ports(sessionRefusal, { reply: "deny", message: "no" })
    await sendDecision({ reply: "allow_always" }, fake.ports)
    expect(fake.sent).toEqual(["allow_always", "deny"])
  })

  it("never offers the session option twice for one approval", async () => {
    const fake = ports(sessionRefusal, { reply: "allow_always" })
    await sendDecision({ reply: "allow_always" }, fake.ports)
    expect(fake.reprompts).toEqual([1])
    expect(fake.sent).toEqual(["allow_always"])
  })

  it("no longer carries the old allowed-once notice", () => {
    expect(Object.keys(decisionModule)).not.toContain("SESSION_APPROVAL_REFUSED")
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
    expect(fake.reprompts).toEqual([])
  })
})
