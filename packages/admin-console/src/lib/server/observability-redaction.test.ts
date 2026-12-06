import { describe, expect, mock, test } from "bun:test"

mock.module("./enterprise-loader", () => ({
  enterpriseScannersLoaded: () => false,
  getLoadedEnterpriseScanners: () => {
    throw new Error("enterprise scanners are not loaded in Community")
  },
}))

const { activeTextRedactor, redactAttributes, redactLogEntry, REDACTED_VALUE } = await import(
  "./observability-redaction"
)

const AWS_KEY = "AKIAZ3X7TQRWB2Y4N5K1"

describe("observability redaction (Community)", () => {
  test("redacts secrets and email addresses in free text", () => {
    const redact = activeTextRedactor()
    const out = redact(`key ${AWS_KEY} owner ops@example.com`)
    expect(out).not.toContain(AWS_KEY)
    expect(out).not.toContain("ops@example.com")
  })

  test("walks nested objects and arrays", () => {
    const out = redactAttributes({
      level1: { level2: { level3: [`uses ${AWS_KEY}`, { mail: "a.b@example.net" }] } },
    })
    const text = JSON.stringify(out)
    expect(text).not.toContain(AWS_KEY)
    expect(text).not.toContain("a.b@example.net")
  })

  test("blanks values under sensitive keys but keeps numeric measures", () => {
    const out = redactAttributes({
      Authorization: "Bearer opaque",
      cookie: "sid=1",
      api_key: { nested: "x" },
      completion_tokens: 12,
      password: 123456,
      api_token: 987654,
      prompt: "draft the board paper",
    })
    expect(out.Authorization).toBe(REDACTED_VALUE)
    expect(out.cookie).toBe(REDACTED_VALUE)
    expect(out.api_key).toBe(REDACTED_VALUE)
    expect(out.completion_tokens).toBe(12)
    expect(out.password).toBe(REDACTED_VALUE)
    expect(out.api_token).toBe(REDACTED_VALUE)
    expect(out.prompt).toBe(REDACTED_VALUE)
  })

  test("redacts the message of a full entry", () => {
    const entry = redactLogEntry({
      timestamp: "2026-10-08T00:00:00.000Z",
      level: "error",
      message: `failed for ${AWS_KEY}`,
      service: "gateway",
    })
    expect(entry.message).not.toContain(AWS_KEY)
    expect(entry.attributes).toEqual({})
  })
})

describe("observability redaction cost bounds", () => {
  test("hostile email-shaped input is capped before any regex runs", () => {
    const started = performance.now()
    const message = activeTextRedactor()(`${"a".repeat(200_000)}@`)
    const attributes = redactAttributes({ hostile: `${"b".repeat(200_000)}@`, list: ["c1@".repeat(70_000)] })
    expect(performance.now() - started).toBeLessThan(250)
    expect(message.length).toBeLessThanOrEqual(8_192 + 32)
    expect(JSON.stringify(attributes).length).toBeLessThan(20_000)
  })

  test("still redacts ordinary emails after bounding the pattern", () => {
    expect(activeTextRedactor()("mail first.last+tag@sub.example.com now")).toBe("mail [EMAIL REDACTED] now")
  })
})

describe("observability redaction of card data and identifiers", () => {
  test("redacts Luhn-valid card numbers and track data in free text, but not a non-Luhn number", () => {
    const redact = activeTextRedactor()
    const out = redact(
      "provider said card 4111111111111111 and ;5555555555554444=29121011000012345? ref 4111111111111112",
    )
    expect(out).not.toContain("4111111111111111")
    expect(out).not.toContain("5555555555554444")
    expect(out).toContain("[REDACTED:payment_card_number]")
    expect(out).toContain("[REDACTED:card_track2]")
    expect(out).toContain("4111111111111112")
  })

  test("redacts card numbers inside structured attributes", () => {
    const text = JSON.stringify(redactAttributes({ error: { detail: "charge 378282246310005 failed" } }))
    expect(text).not.toContain("378282246310005")
  })

  test("treats sessionPrefix-style keys as sensitive", () => {
    const out = redactAttributes({ sessionPrefix: "3f9a1c0d", session_prefix: "3f9a1c0d", sessionFingerprint: "abc" })
    expect(out).toEqual({ sessionPrefix: REDACTED_VALUE, session_prefix: REDACTED_VALUE, sessionFingerprint: "abc" })
  })

  test("keeps the first-run setup code out of log entries that are stored", () => {
    const entry = redactLogEntry({
      timestamp: new Date().toISOString(),
      level: "info",
      message:
        "First-run setup code: 7K3M-Q9TB-2XWD-HV8N-4RJC-PZ6A-E1GY-0S5F Enter it at /setup. It is valid until setup completes or the console restarts.",
      service: "admin-console",
      attributes: {},
    })
    expect(entry.message).not.toContain("7K3M")
    expect(entry.message).toContain("First-run setup code: [REDACTED]")
  })
})
