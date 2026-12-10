import { beforeEach, describe, expect, mock, test } from "bun:test"
import { createHash } from "node:crypto"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const KEY: AuditFingerprint.Key = { version: 4, material: new Uint8Array(32).fill(5) }

const state = { tenant: TENANT as string | undefined, keyFails: false, licensed: true }
const fingerprinted: string[] = []
const warnings: unknown[] = []

mock.module("#lib/server/audit.ts", () => ({ resolveDeploymentTenantId: async () => state.tenant }))
mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: async () => state.licensed }))
mock.module("#lib/server/audit-fingerprint-keys.ts", () => ({
  usernameAuditFingerprint: async (tenantId: string, username: string) => {
    if (state.keyFails) throw new TypeError("decrypt failed")
    if (tenantId !== TENANT) throw new Error("wrong tenant")
    fingerprinted.push(tenantId)
    return AuditFingerprint.username(AuditFingerprint.purposeKey(KEY, "username"), username)
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { warn: (...args: unknown[]) => warnings.push(args), info: () => {}, error: () => {}, debug: () => {} },
}))

const { attemptedUsernameHash } = await import("./audit-auth-failure-sampling-username")

beforeEach(() => {
  state.tenant = TENANT
  state.keyFails = false
  state.licensed = true
  fingerprinted.length = 0
  warnings.length = 0
})

describe("attemptedUsernameHash", () => {
  test("is the keyed fingerprint of the normalised username, not a plain digest", async () => {
    const hash = await attemptedUsernameHash("  Mallory@Example.com ")
    expect(hash).toBe(AuditFingerprint.username(AuditFingerprint.purposeKey(KEY, "username"), "mallory@example.com"))
    expect(hash).not.toBe(AuditFingerprint.username(AuditFingerprint.purposeKey(KEY, "pattern"), "mallory@example.com"))
    expect(hash).toStartWith("hkdf-hmac-sha256:v4:")
    expect(hash).not.toContain(createHash("sha256").update("mallory@example.com").digest("hex"))
  })

  test("is left out, with a warning that names no username, when no key can be used", async () => {
    state.keyFails = true
    expect(await attemptedUsernameHash("mallory@example.com")).toBeUndefined()
    expect(JSON.stringify(warnings)).not.toContain("mallory")
    expect(warnings).toHaveLength(1)
  })

  test("is left out without the auditTrail licence, and no key is used or created", async () => {
    state.licensed = false
    expect(await attemptedUsernameHash("mallory@example.com")).toBeUndefined()
    expect(fingerprinted).toEqual([])
    expect(warnings).toEqual([])
  })

  test("is left out before the deployment has a tenant", async () => {
    state.tenant = undefined
    expect(await attemptedUsernameHash("mallory@example.com")).toBeUndefined()
  })
})
