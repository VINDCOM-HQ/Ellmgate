import { describe, expect, it, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { strings as uiEnglish } from "@ellmgate-ai/ui/locales/en"
import {
  ACCOUNT_SUSPENDED_FALLBACK,
  COMPACTED_NOTICE,
  QUOTA_EXCEEDED_FALLBACK,
  accountSuspendedMessage,
  contextOverflowMessage,
  isContextOverflowError,
  quotaExceededMessage,
} from "./session-notices"

const fixtures = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../../platform-core/src/schemas/context-policy-fixtures.json"), "utf8"),
) as { messages: { overflow: string; overflowAutoOff: string; compacted: string } }

describe("session compaction notice", () => {
  test("uses the shared fixture wording", () => {
    expect(COMPACTED_NOTICE).toBe(fixtures.messages.compacted)
  })

  test("the in-conversation notice matches the shared wording", () => {
    expect(uiEnglish["kit.reply.compacted"]).toBe(fixtures.messages.compacted)
  })
})

describe("context overflow session error", () => {
  test("returns the engine's message for a context_length_exceeded turn error", () => {
    const message = `${fixtures.messages.overflow} ${fixtures.messages.overflowAutoOff}`
    const error = { code: "context_length_exceeded", message }
    expect(isContextOverflowError(error)).toBe(true)
    expect(contextOverflowMessage(error)).toBe(message)
  })

  test("falls back to the shared wording when the error carries no message", () => {
    expect(contextOverflowMessage({ code: "context_length_exceeded" })).toBe(fixtures.messages.overflow)
    expect(contextOverflowMessage({ code: "context_length_exceeded", message: "  " })).toBe(fixtures.messages.overflow)
  })

  test("ignores other session errors", () => {
    expect(isContextOverflowError({ code: "upstream_error", message: "boom" })).toBe(false)
    expect(contextOverflowMessage({ name: "ContextOverflowError", data: { message: "boom" } })).toBeNull()
    expect(contextOverflowMessage("context_length_exceeded")).toBeNull()
    expect(contextOverflowMessage(undefined)).toBeNull()
  })
})

describe("quotaExceededMessage", () => {
  it("surfaces the engine's limit and reset text", () => {
    expect(
      quotaExceededMessage({
        code: "quota_exceeded",
        message: 'Usage limit reached: the "Team cap" cost limit has been exceeded. It resets at 2026-09-01 00:00 UTC.',
      }),
    ).toBe('Usage limit reached: the "Team cap" cost limit has been exceeded. It resets at 2026-09-01 00:00 UTC.')
  })

  it("falls back without a message and ignores other errors", () => {
    expect(quotaExceededMessage({ code: "quota_exceeded" })).toBe(QUOTA_EXCEEDED_FALLBACK)
    expect(quotaExceededMessage({ code: "upstream_error", message: "x" })).toBeNull()
  })
})

describe("accountSuspendedMessage", () => {
  it("surfaces the engine's suspension turn error", () => {
    expect(
      accountSuspendedMessage({
        code: "account_suspended",
        message: "Your account has been suspended by your organisation.",
      }),
    ).toBe(ACCOUNT_SUSPENDED_FALLBACK)
  })

  it("handles the flat and nested gateway shapes", () => {
    expect(accountSuspendedMessage({ code: "account_suspended", message: "Suspended by IT." })).toBe("Suspended by IT.")
    expect(
      accountSuspendedMessage({
        error: { code: "account_suspended", type: "permission_error", message: ACCOUNT_SUSPENDED_FALLBACK },
      }),
    ).toBe(ACCOUNT_SUSPENDED_FALLBACK)
    expect(accountSuspendedMessage({ error: { code: "account_suspended" } })).toBe(ACCOUNT_SUSPENDED_FALLBACK)
  })

  it("falls back when the message is missing or oversized and ignores other errors", () => {
    expect(accountSuspendedMessage({ code: "account_suspended" })).toBe(ACCOUNT_SUSPENDED_FALLBACK)
    expect(accountSuspendedMessage({ code: "account_suspended", message: "x".repeat(301) })).toBe(
      ACCOUNT_SUSPENDED_FALLBACK,
    )
    expect(accountSuspendedMessage({ name: "AccountSuspendedError" })).toBeNull()
    expect(accountSuspendedMessage({ code: "quota_exceeded" })).toBeNull()
    expect(accountSuspendedMessage(undefined)).toBeNull()
  })
})
