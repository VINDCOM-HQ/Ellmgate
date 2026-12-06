import { TURN_TERMINAL_EVENTS } from "@vindcom/platform-core/gateway-api/turn-events"
import { afterEach, describe, expect, it } from "bun:test"
import { fetchSse } from "./sse-fetch"
import { messageFromError } from "./gateway-error-message"
import { nativeGatewayFrameToDelta } from "./parse-native-gateway-sse"
import { ACCOUNT_SUSPENDED_MESSAGE, AccountSuspendedError, isAccountSuspendedCode } from "./account-suspended"

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

const contractBody = {
  error: { code: "account_suspended", type: "permission_error", message: ACCOUNT_SUSPENDED_MESSAGE },
}

describe("account_suspended mapping", () => {
  it("fetchSse raises an AccountSuspendedError on a 403 suspension response", async () => {
    globalThis.fetch = Object.assign(
      async () =>
        new Response(JSON.stringify(contractBody), {
          status: 403,
          headers: { "x-ellmgate-error-code": "account_suspended", "content-type": "application/json" },
        }),
      { preconnect: realFetch.preconnect },
    )
    const failure = await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      { terminalEvents: TURN_TERMINAL_EVENTS },
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AccountSuspendedError)
    expect(messageFromError(failure)).toBe(ACCOUNT_SUSPENDED_MESSAGE)
  })

  it("maps the streaming suspension frame", () => {
    const data = JSON.stringify({ code: "account_suspended", message: ACCOUNT_SUSPENDED_MESSAGE })
    expect(nativeGatewayFrameToDelta({ event: "turn.failed", data })).toEqual({
      type: "error",
      message: ACCOUNT_SUSPENDED_MESSAGE,
      code: "account_suspended",
    })
  })

  it("always shows the fixed client text and never the server's", () => {
    const data = JSON.stringify({ code: "account_suspended", message: "server-authored text" })
    expect(nativeGatewayFrameToDelta({ event: "turn.failed", data })).toEqual({
      type: "error",
      message: ACCOUNT_SUSPENDED_MESSAGE,
      code: "account_suspended",
    })
    expect(new AccountSuspendedError().message).toBe(ACCOUNT_SUSPENDED_MESSAGE)
    expect(isAccountSuspendedCode("quota_exceeded")).toBe(false)
    expect(isAccountSuspendedCode("account_suspended")).toBe(true)
  })
})
