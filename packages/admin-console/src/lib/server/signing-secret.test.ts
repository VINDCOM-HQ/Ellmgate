import { describe, expect, test, mock, afterAll } from "bun:test"
import { Encryption } from "@vindcom/platform-core/security/encryption"

const TEST_KEY = "0123456789abcdef0123456789abcdef"
import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ ENCRYPTION_KEY: TEST_KEY }),
}))
const tenantRows = new Map<string, ReadonlyArray<{ auditSigningKeyEnc: string }>>()
const selectTenant = () => ({
  from: () => ({
    where: (tenantId: string) => ({ limit: async () => tenantRows.get(tenantId) ?? [] }),
  }),
})
mock.module("#db", () => ({ db: () => ({ select: selectTenant }) }))
mock.module("drizzle-orm", () => ({ eq: (_column: unknown, value: string) => value }))
mock.module("#schema", () => ({ tenantTable: {} }))

const { getAuditSigningKeyFromRow, generateAuditSigningKey, loadAuditSigningKey } = await import("./signing-secret")

describe("loadAuditSigningKey", () => {
  test("returns null only when the tenant does not exist", async () => {
    expect(await loadAuditSigningKey("missing-tenant")).toBeNull()
  })

  test("decrypts the key stored on an existing tenant", async () => {
    const key = "cc".repeat(32)
    tenantRows.set("present-tenant", [{ auditSigningKeyEnc: await Encryption.encrypt(key, TEST_KEY) }])
    expect(await loadAuditSigningKey("present-tenant")).toBe(key)
  })
})

describe("getAuditSigningKeyFromRow", () => {
  test("returns the decrypted key for HMAC keying, never the ciphertext", async () => {
    const key = "bb".repeat(32)
    const enc = await Encryption.encrypt(key, TEST_KEY)
    const result = await getAuditSigningKeyFromRow({ auditSigningKeyEnc: enc })
    expect(result).toBe(key)
    expect(result).not.toBe(enc)
  })
})

describe("generateAuditSigningKey", () => {
  test("256-bit hex plaintext, ciphertext decrypts back to it", async () => {
    const { plaintext, encrypted } = await generateAuditSigningKey()
    expect(plaintext).toMatch(/^[0-9a-f]{64}$/)
    expect(encrypted).not.toBe(plaintext)
    expect(await Encryption.decrypt(encrypted, TEST_KEY)).toBe(plaintext)
  })

  test("each call produces a fresh key (CSPRNG)", async () => {
    const a = await generateAuditSigningKey()
    const b = await generateAuditSigningKey()
    expect(a.plaintext).not.toBe(b.plaintext)
  })

  test("a generated key round-trips through getAuditSigningKeyFromRow", async () => {
    const { plaintext, encrypted } = await generateAuditSigningKey()
    expect(await getAuditSigningKeyFromRow({ auditSigningKeyEnc: encrypted })).toBe(plaintext)
  })
})

afterAll(() => {
  mock.restore()
})
