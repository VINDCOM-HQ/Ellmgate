import { describe, it, expect } from "bun:test"
import { patternFingerprint } from "./pattern-fingerprint"

const LEAKED_COMMAND = "curl -H 'Authorization: Bearer sk-live-SUPERSECRETVALUE' https://example.invalid"
const LEAKED_COMMAND_DIGEST = "sha256:b1d5c2e2b4d096589020d96422320f6002be59d0264f9b11c051330b1fa9e176"

const MULTI_VALUE_DIGEST = "sha256:65e7ad0a48573d46d7b9451eb46c3a20b4ca925cad9d72199f7a635a2b37246d"

describe("patternFingerprint", () => {
  it("matches the fixed vector computed from the Rust pattern_fingerprint algorithm (single value)", () => {
    expect(patternFingerprint([LEAKED_COMMAND])).toBe(LEAKED_COMMAND_DIGEST)
  })

  it("matches the fixed vector computed from the Rust pattern_fingerprint algorithm (multi-value, RS-joined)", () => {
    const values = ["bash(cmd=aws configure set aws_secret_access_key sk-live-ABCDEF123456)", "sessionId=s1"]
    expect(patternFingerprint(values)).toBe(MULTI_VALUE_DIGEST)
  })

  it("never returns the plaintext input", () => {
    const digest = patternFingerprint([LEAKED_COMMAND])
    expect(digest).not.toContain(LEAKED_COMMAND)
    expect(digest).not.toContain("sk-live-SUPERSECRETVALUE")
    expect(digest).not.toContain("Bearer")
  })

  it("produces a stable digest for the same input across calls", () => {
    const first = patternFingerprint([LEAKED_COMMAND])
    const second = patternFingerprint([LEAKED_COMMAND])
    expect(first).toBe(second)
  })

  it("produces a different digest for a different input", () => {
    const a = patternFingerprint(["totally-different-command --flag"])
    const b = patternFingerprint([LEAKED_COMMAND])
    expect(a).not.toBe(b)
  })

  it("returns undefined when there are no patterns", () => {
    expect(patternFingerprint(undefined)).toBeUndefined()
    expect(patternFingerprint(null)).toBeUndefined()
    expect(patternFingerprint([])).toBeUndefined()
  })

  it("returns undefined when the value is not an array", () => {
    expect(patternFingerprint("not-an-array")).toBeUndefined()
    expect(patternFingerprint(42)).toBeUndefined()
  })

  it("ignores non-string entries rather than throwing", () => {
    expect(patternFingerprint([1, null, undefined, {}])).toBeUndefined()
    expect(patternFingerprint([LEAKED_COMMAND, 1, null])).toBe(LEAKED_COMMAND_DIGEST)
  })
})
