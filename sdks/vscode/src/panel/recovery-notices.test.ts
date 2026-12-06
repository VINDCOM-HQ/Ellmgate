import { describe, expect, it } from "bun:test"
import { claimRecoveryNotices, recoveryMessagesOf, showRecoveryNotices } from "./recovery-notices"
import { operationOf, recordedExchange } from "./engine-exchanges.test-support"

const TEXT = "Local data on this device could not be opened and was set aside; sign in or enrol again."

function answerOf(name: string) {
  const exchange = recordedExchange("claimRecoveryNotices", name)
  return { status: exchange.response.status, body: exchange.response.body }
}

describe("recoveryMessagesOf", () => {
  it("reads the claimed notice text", () => {
    const { status, body } = answerOf("one")
    expect(recoveryMessagesOf(status, body)).toEqual([TEXT])
  })

  it("shows one message for several notices with the same text", () => {
    const { body } = answerOf("one")
    const notice = (body as { data: unknown[] }).data[0]
    expect(recoveryMessagesOf(200, { data: [notice, notice] })).toEqual([TEXT])
  })

  it("shows nothing when nothing was claimed, the engine refused or the reply is unexpected", () => {
    const { status, body } = answerOf("basic")
    expect(recoveryMessagesOf(status, body)).toEqual([])
    expect(recoveryMessagesOf(500, { error: { code: "internal_error" } })).toEqual([])
    expect(recoveryMessagesOf(200, { data: [{ store: "C:/Users/someone", reason: "x" }] })).toEqual([])
  })
})

describe("claimRecoveryNotices", () => {
  it("posts the claim with the client handshake and no workspace", async () => {
    const seen: Array<{ url: string; method: string; headers: Record<string, string> }> = []
    const messages = await claimRecoveryNotices(
      { baseUrl: "http://127.0.0.1:4096/", authHeader: "Basic abc" },
      async (url, init) => {
        seen.push({ url, method: init.method, headers: init.headers })
        const { status, body } = answerOf("one")
        return { status, json: async () => body }
      },
    )
    expect(messages).toEqual([TEXT])
    expect(seen).toHaveLength(1)
    expect(operationOf("POST", new URL(seen[0].url).pathname)).toBe("claimRecoveryNotices")
    expect(seen[0].headers["x-ellmgate-client"]).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(seen[0].headers.Authorization).toBe("Basic abc")
    expect(seen[0].headers["x-ellmgate-workspace"]).toBeUndefined()
  })

  it("shows nothing when the engine cannot be reached", async () => {
    const messages = await claimRecoveryNotices({ baseUrl: "http://127.0.0.1:1", authHeader: undefined }, async () => {
      throw new Error("refused")
    })
    expect(messages).toEqual([])
  })
})

describe("showRecoveryNotices", () => {
  it("shows each message as an Ellmgate warning", () => {
    const shown: string[] = []
    const count = showRecoveryNotices([TEXT], {
      showWarningMessage: async (message) => {
        shown.push(message)
        return undefined
      },
    })
    expect(count).toBe(1)
    expect(shown).toEqual([`Ellmgate: ${TEXT}`])
  })
})
