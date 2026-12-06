import { describe, expect, it } from "bun:test"
import { AUDIT_REDACTED, auditDiff, auditSnapshot, isSensitiveAuditKey } from "./audit-details"

describe("isSensitiveAuditKey", () => {
  it("flags secrets, tokens, passwords, key material, prompts and content", () => {
    const sensitive = [
      "apiKey",
      "api_key",
      "privateKey",
      "signingKey",
      "key",
      "clientSecret",
      "accessToken",
      "refresh_token",
      "password",
      "newPassword",
      "systemPrompt",
      "content",
      "messageBody",
      "credentials",
    ]
    expect(sensitive.filter((key) => !isSensitiveAuditKey(key))).toEqual([])
  })

  it("leaves ordinary configuration keys alone", () => {
    const ordinary = ["name", "enabled", "threshold", "keyId", "provider", "metric", "widgets"]
    expect(ordinary.filter((key) => isSensitiveAuditKey(key))).toEqual([])
  })
})

describe("auditSnapshot", () => {
  it("keeps only allowlisted keys", () => {
    expect(auditSnapshot({ name: "a", enabled: true, other: 1 }, ["name", "enabled"])).toEqual({
      name: "a",
      enabled: true,
    })
  })

  it("returns null for a missing source", () => {
    expect(auditSnapshot(null, ["name"])).toBeNull()
    expect(auditSnapshot(undefined, ["name"])).toBeNull()
  })

  it("masks secrets even when allowlisted", () => {
    const snapshot = auditSnapshot({ apiKey: "sk-live-123", password: "", token: null }, [
      "apiKey",
      "password",
      "token",
    ])
    expect(snapshot).toEqual({ apiKey: AUDIT_REDACTED, password: null, token: null })
    expect(JSON.stringify(snapshot)).not.toContain("sk-live-123")
  })

  it("keeps boolean and numeric switches under credential-sounding keys but masks their strings", () => {
    const snapshot = auditSnapshot(
      {
        secretScanning: { enabled: true, mode: "block" },
        redactToolOutputSecrets: false,
        tokenTtlMinutes: 30,
        apiKey: { value: "sk-live-123", rotated: true },
      },
      ["secretScanning", "redactToolOutputSecrets", "tokenTtlMinutes", "apiKey"],
    )
    expect(snapshot).toEqual({
      secretScanning: { enabled: true, mode: AUDIT_REDACTED },
      redactToolOutputSecrets: false,
      tokenTtlMinutes: 30,
      apiKey: { value: AUDIT_REDACTED, rotated: true },
    })
  })

  it("masks prompt and content values entirely, whatever their shape", () => {
    const snapshot = auditSnapshot(
      { systemPrompt: { text: "be evil" }, content: [{ type: "text", text: "hi" }], messageCount: 3 },
      ["systemPrompt", "content", "messageCount"],
    )
    expect(snapshot).toEqual({ systemPrompt: AUDIT_REDACTED, content: AUDIT_REDACTED, messageCount: AUDIT_REDACTED })
    expect(JSON.stringify(snapshot)).not.toContain("be evil")
  })

  it("records only the host of a webhook URL", () => {
    const snapshot = auditSnapshot({ webhookUrl: "https://hooks.example.com/T000/B000/secretpath" }, ["webhookUrl"])
    expect(snapshot).toEqual({ webhookUrl: "hooks.example.com" })
  })

  it("masks an unparsable webhook value", () => {
    expect(auditSnapshot({ webhookUrl: "not a url" }, ["webhookUrl"])).toEqual({ webhookUrl: AUDIT_REDACTED })
  })

  it("masks sensitive keys nested inside allowlisted objects", () => {
    const snapshot = auditSnapshot({ config: { headerToken: "abc", channel: "ops" } }, ["config"])
    expect(snapshot).toEqual({ config: { headerToken: AUDIT_REDACTED, channel: "ops" } })
  })

  it("truncates long strings and serialises dates", () => {
    const when = new Date("2026-01-01T00:00:00.000Z")
    const snapshot = auditSnapshot({ name: "x".repeat(400), at: when }, ["name", "at"])
    expect(String(snapshot?.name).length).toBeLessThan(300)
    expect(snapshot?.at).toBe("2026-01-01T00:00:00.000Z")
  })
})

describe("auditDiff", () => {
  it("builds before and after and lists changed keys", () => {
    const diff = auditDiff({ name: "a", enabled: true }, { name: "b", enabled: true }, ["name", "enabled"])
    expect(diff).toEqual({
      before: { name: "a", enabled: true },
      after: { name: "b", enabled: true },
      changed: ["name"],
    })
  })

  it("reports a rotated secret as changed without revealing either value", () => {
    const diff = auditDiff({ apiKey: "old-secret" }, { apiKey: "new-secret" }, ["apiKey"])
    expect(diff.changed).toEqual(["apiKey"])
    expect(JSON.stringify(diff)).not.toContain("old-secret")
    expect(JSON.stringify(diff)).not.toContain("new-secret")
  })

  it("handles create and delete shapes", () => {
    expect(auditDiff(null, { name: "a" }, ["name"])).toEqual({ before: null, after: { name: "a" }, changed: ["name"] })
    expect(auditDiff({ name: "a" }, null, ["name"])).toEqual({ before: { name: "a" }, after: null, changed: ["name"] })
  })

  it("does not mutate its inputs", () => {
    const before = Object.freeze({ name: "a", apiKey: "k" })
    const after = Object.freeze({ name: "b", apiKey: "k" })
    expect(() => auditDiff(before, after, ["name", "apiKey"])).not.toThrow()
    expect(before).toEqual({ name: "a", apiKey: "k" })
  })
})
