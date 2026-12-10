import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AuditFingerprint } from "./audit-fingerprint"
import { AuditFingerprintWire } from "./audit-fingerprint-wire"

const WIRE_SOURCE = readFileSync(join(import.meta.dir, "audit-fingerprint-wire.ts"), "utf8")
const KEY = Buffer.alloc(AuditFingerprintWire.KEY_BYTES, 7).toString("base64url")

describe("AuditFingerprintWire", () => {
  it("is the schema the Node fingerprint module uses", () => {
    expect(AuditFingerprint.WireKey).toBe(AuditFingerprintWire.WireKey)
    expect(AuditFingerprint.Version).toBe(AuditFingerprintWire.Version)
    expect(AuditFingerprint.WIRE_SCHEME).toBe(AuditFingerprintWire.SCHEME)
    expect(AuditFingerprint.KEY_BYTES).toBe(AuditFingerprintWire.KEY_BYTES)
    expect(AuditFingerprint.MAX_VERSION).toBe(AuditFingerprintWire.MAX_VERSION)
  })

  it("accepts a well-formed wire key and refuses a malformed one", () => {
    expect(AuditFingerprintWire.WireKey.safeParse({ scheme: 2, version: 1, key: KEY }).success).toBe(true)
    expect(AuditFingerprintWire.WireKey.safeParse({ scheme: 1, version: 1, key: KEY }).success).toBe(false)
    expect(AuditFingerprintWire.WireKey.safeParse({ scheme: 2, version: 0, key: KEY }).success).toBe(false)
    expect(AuditFingerprintWire.WireKey.safeParse({ scheme: 2, version: 1, key: "c2hvcnQ" }).success).toBe(false)
  })

  it("imports no Node built-in, so browser bundles can parse the managed config", () => {
    expect(WIRE_SOURCE).not.toMatch(/from\s+["']node:/)
    expect(WIRE_SOURCE).not.toMatch(/\bBuffer\b/)
  })
})
