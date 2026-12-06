import { describe, expect, test } from "bun:test"
import { ConsoleApiError } from "#lib/console-fetch.ts"
import { assistantRefusalText } from "./assistant-refusal"

function refusal(status: number, code: string): ConsoleApiError {
  return new ConsoleApiError(status, "server text", code, null)
}

describe("assistant refusal text", () => {
  test.each([
    [503, "assistant_not_configured"],
    [503, "assistant_misconfigured"],
    [403, "assistant_no_permission"],
    [503, "assistant_no_model"],
  ])("shows the panel's own text for %p %p, never the server message", (status, code) => {
    const text = assistantRefusalText(refusal(status, code))
    expect(text).not.toBeNull()
    expect(text).not.toBe("server text")
  })

  test("leaves other refusals to the caller", () => {
    expect(assistantRefusalText(refusal(403, "forbidden"))).toBeNull()
    expect(assistantRefusalText(new Error("assistant_no_model"))).toBeNull()
  })
})
