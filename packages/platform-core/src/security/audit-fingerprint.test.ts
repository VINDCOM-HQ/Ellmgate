import { describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { AuditFingerprint } from "./audit-fingerprint"

const KEY: AuditFingerprint.Key = { version: 3, material: new Uint8Array(32).map((_, index) => index) }
const OTHER_KEY: AuditFingerprint.Key = { version: 4, material: new Uint8Array(32).fill(7) }
const PATTERN_KEY = AuditFingerprint.purposeKey(KEY, "pattern")
const USERNAME_KEY = AuditFingerprint.purposeKey(KEY, "username")

describe("AuditFingerprint", () => {
  it("derives the pattern key the Rust engine receives and matches its vectors", () => {
    const wire = AuditFingerprint.keyToWire(PATTERN_KEY)
    expect({ scheme: wire.scheme, version: wire.version }).toEqual({ scheme: 2, version: 3 })
    expect(createHash("sha256").update(Buffer.from(wire.key, "base64url")).digest("hex")).toBe(
      "78593390689c9a4d7150cae277577d3f6e8ae46b31e607f429c3a722e06bf527",
    )
    expect(AuditFingerprint.pattern(PATTERN_KEY, ["git push origin main", "rm -rf build"])).toBe(
      "hkdf-hmac-sha256:v3:47b2ccb033db2e8c5e3581626ffd436c78ab71980618d7a42b1018fe91b970d4",
    )
    expect(AuditFingerprint.pattern(PATTERN_KEY, ["src/main.rs"])).toBe(
      "hkdf-hmac-sha256:v3:bb503698ebcc695eefcf4f4242231c0d9f8461adea9f95bc1610d7767c68d049",
    )
    expect(AuditFingerprint.username(USERNAME_KEY, "  Alice@Example.com ")).toBe(
      "hkdf-hmac-sha256:v3:75407b3c894a7c88a10dc1056649b48d765660b225e0ad2db3a2d1cb36b84c72",
    )
  })

  it("keeps the username key out of reach of a holder of the pattern key", () => {
    expect(Buffer.from(PATTERN_KEY.material).equals(Buffer.from(USERNAME_KEY.material))).toBe(false)
    expect(Buffer.from(PATTERN_KEY.material).equals(Buffer.from(KEY.material))).toBe(false)
    expect(AuditFingerprint.username(PATTERN_KEY, "alice@example.com")).not.toBe(
      AuditFingerprint.username(USERNAME_KEY, "alice@example.com"),
    )
    expect(AuditFingerprint.purposeKey(KEY, "pattern")).toEqual(PATTERN_KEY)
    expect(AuditFingerprint.purposeKey(OTHER_KEY, "pattern").version).toBe(4)
  })

  it("reproduces the version 1 keyed forms written under the root key before purpose keys", () => {
    expect(AuditFingerprint.keyedPatternV1(KEY, ["git push origin main", "rm -rf build"])).toBe(
      "hmac-sha256:v3:9e5251a021b316e3a01c07b7a85824538a32e6f8d2a642b49607198722aa6250",
    )
    expect(AuditFingerprint.keyedUsernameV1(KEY, "  Alice@Example.com ")).toBe(
      "hmac-sha256:v3:2ceeefc8ca3c74c691f8a951c0079f4cc2fdcf51ae5163d12537cb13f1e780df",
    )
    expect(AuditFingerprint.keyedPatternV1(KEY, [])).toBeUndefined()
  })

  it("cannot be reproduced without the key", () => {
    const keyed = AuditFingerprint.pattern(PATTERN_KEY, ["git status"])
    const plain = createHash("sha256").update("git status").digest("hex")
    expect(keyed).not.toContain(plain)
    expect(AuditFingerprint.pattern(AuditFingerprint.purposeKey(OTHER_KEY, "pattern"), ["git status"])).not.toBe(keyed)
  })

  it("keeps the pattern and username domains apart under one key", () => {
    expect(AuditFingerprint.pattern(PATTERN_KEY, ["alice@example.com"])).not.toBe(
      AuditFingerprint.username(PATTERN_KEY, "alice@example.com"),
    )
  })

  it("refuses a pattern that contains the field separator so two lists can never collide", () => {
    const separator = String.fromCharCode(0x1e)
    expect(AuditFingerprint.pattern(PATTERN_KEY, [`a${separator}b`])).toBeUndefined()
    expect(AuditFingerprint.keyedPatternV1(KEY, [`a${separator}b`])).toBeUndefined()
    expect(AuditFingerprint.legacyPattern([`a${separator}b`])).toBeUndefined()
    expect(AuditFingerprint.pattern(PATTERN_KEY, ["a", "b"])).toBeString()
    expect(AuditFingerprint.isPatternValue(`a${separator}b`)).toBe(false)
    expect(AuditFingerprint.candidates("pattern", [KEY], [`a${separator}b`])).toEqual([])
  })

  it("refuses a parsed key version above the largest version a key can have", () => {
    const digest = "b".repeat(64)
    expect(AuditFingerprint.parse(`hkdf-hmac-sha256:v1000000:${digest}`)).toEqual({
      algorithm: "hkdf-hmac-sha256",
      version: 1_000_000,
      digest,
    })
    expect(AuditFingerprint.parse(`hkdf-hmac-sha256:v1000001:${digest}`)).toBeNull()
    expect(AuditFingerprint.parse(`hmac-sha256:v9999999:${digest}`)).toBeNull()
    expect(AuditFingerprint.Value.safeParse(`hmac-sha256:v9999999:${digest}`).success).toBe(false)
  })

  it("has no fingerprint for an empty pattern list", () => {
    expect(AuditFingerprint.pattern(PATTERN_KEY, [])).toBeUndefined()
    expect(AuditFingerprint.legacyPattern([])).toBeUndefined()
  })

  it("reproduces the legacy unkeyed forms for rows stored before keyed fingerprints", () => {
    const joined = ["a", "b"].join(String.fromCharCode(0x1e))
    expect(AuditFingerprint.legacyPattern(["a", "b"])).toBe(
      `sha256:${createHash("sha256").update(joined).digest("hex")}`,
    )
    expect(AuditFingerprint.legacyUsername(" Bob@Example.com")).toBe(
      createHash("sha256").update("bob@example.com").digest("hex"),
    )
  })

  it("lists the purpose key form and the version 1 form for every key version, then the legacy form", () => {
    const pattern = AuditFingerprint.candidates("pattern", [KEY, OTHER_KEY], ["ls"])
    expect(pattern).toHaveLength(5)
    expect(pattern.map((value) => AuditFingerprint.parse(value))).toEqual([
      { algorithm: "hkdf-hmac-sha256", version: 3, digest: expect.any(String) },
      { algorithm: "hmac-sha256", version: 3, digest: expect.any(String) },
      { algorithm: "hkdf-hmac-sha256", version: 4, digest: expect.any(String) },
      { algorithm: "hmac-sha256", version: 4, digest: expect.any(String) },
      { algorithm: "sha256", digest: expect.any(String) },
    ])
    expect(pattern[0]).toBe(AuditFingerprint.pattern(PATTERN_KEY, ["ls"]))
    const usernames = AuditFingerprint.candidates("username", [KEY], ["a@example.com", "b@example.com"])
    expect(usernames).toHaveLength(6)
    expect(usernames[0]).toBe(AuditFingerprint.username(USERNAME_KEY, "a@example.com"))
  })

  it("parses derived, version 1 keyed, legacy prefixed and legacy bare forms and refuses anything else", () => {
    const digest = "a".repeat(64)
    expect(AuditFingerprint.parse(`hkdf-hmac-sha256:v7:${digest}`)).toEqual({
      algorithm: "hkdf-hmac-sha256",
      version: 7,
      digest,
    })
    expect(AuditFingerprint.parse(`hmac-sha256:v12:${digest}`)).toEqual({
      algorithm: "hmac-sha256",
      version: 12,
      digest,
    })
    expect(AuditFingerprint.parse(`sha256:${digest}`)).toEqual({ algorithm: "sha256", digest })
    expect(AuditFingerprint.parse(digest)).toEqual({ algorithm: "sha256", digest })
    expect(AuditFingerprint.parse(`hkdf-hmac-sha256:v0:${digest}`)).toBeNull()
    expect(AuditFingerprint.parse(`hmac-sha256:v1:${digest.toUpperCase()}`)).toBeNull()
    expect(AuditFingerprint.parse("git push")).toBeNull()
  })

  it("round-trips a scheme 2 wire key and refuses another scheme or a key of the wrong length", () => {
    const wire = AuditFingerprint.keyToWire(OTHER_KEY)
    expect(AuditFingerprint.WireKey.safeParse(wire).success).toBe(true)
    expect(AuditFingerprint.keyFromWire(wire)).toEqual(OTHER_KEY)
    expect(AuditFingerprint.WireKey.safeParse({ ...wire, scheme: 1 }).success).toBe(false)
    expect(AuditFingerprint.WireKey.safeParse({ version: 4, key: wire.key }).success).toBe(false)
    expect(AuditFingerprint.WireKey.safeParse({ scheme: 2, version: 1, key: "c2hvcnQ" }).success).toBe(false)
    expect(AuditFingerprint.WireKey.safeParse({ scheme: 2, version: 0, key: wire.key }).success).toBe(false)
    expect(AuditFingerprint.newSecret()).toHaveLength(32)
  })
})
