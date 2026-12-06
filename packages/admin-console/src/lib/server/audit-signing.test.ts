import { beforeEach, describe, expect, it, mock } from "bun:test"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const ACTOR = "a0000000-0000-4000-8000-000000000002"
const KEY = "unit-audit-signing-key"

const keyState: { value: string | null | Error } = { value: KEY }
const loads: string[] = []
mock.module("./signing-secret", () => ({
  loadAuditSigningKey: async (tenantId: string) => {
    loads.push(tenantId)
    if (keyState.value instanceof Error) throw keyState.value
    return keyState.value
  },
}))

const logged: Array<{ message: string; fields: Record<string, unknown> }> = []
mock.module("./server-logger", () => ({
  logger: {
    error: (message: string, fields: Record<string, unknown>) => logged.push({ message, fields }),
    warn: () => undefined,
    info: () => undefined,
    debug: () => undefined,
  },
}))

const { AuditSigningKeyUnavailable, bindConsoleAuditSigner, clearAuditSigningKeyCache, signAuditRow } = await import(
  "./audit-signing"
)
const core = await import("@vindcom/admin-console-core/audit-signer")
const { auditSignatureContent } = await import("@vindcom/platform-core/security/audit-integrity")
const { ConfigIntegrity } = await import("@vindcom/platform-core/security/config-integrity")

const ROW = {
  tenantId: TENANT,
  actorId: ACTOR,
  action: "create",
  resource: "models",
  details: { method: "POST", status: 201 },
  ipAddress: "203.0.113.10",
}

beforeEach(() => {
  keyState.value = KEY
  loads.length = 0
  logged.length = 0
  clearAuditSigningKeyCache()
})

describe("console audit signing", () => {
  it("signs the row so the chain verifier accepts it", async () => {
    const signed = await signAuditRow(ROW)
    const content = auditSignatureContent({
      tenantId: TENANT,
      actorId: ACTOR,
      action: "create",
      resource: "models",
      resourceId: null,
      details: ROW.details,
      ipAddress: ROW.ipAddress,
      signedAt: signed.signedAt,
    })
    expect(await ConfigIntegrity.verify(content, signed.signature, KEY)).toBe(true)
    expect(signed).toMatchObject(ROW)
  })

  it("refuses to sign when the tenant does not exist and logs a security event", async () => {
    keyState.value = null
    await expect(signAuditRow(ROW)).rejects.toBeInstanceOf(AuditSigningKeyUnavailable)
    expect(logged).toHaveLength(1)
    expect(logged[0]!.fields).toMatchObject({ security: true, tenantId: TENANT, reason: "missing" })
  })

  it("refuses to sign when the key cannot be decrypted and never logs key material", async () => {
    keyState.value = new Error(`decrypt failed for ${KEY}`)
    await expect(signAuditRow(ROW)).rejects.toBeInstanceOf(AuditSigningKeyUnavailable)
    expect(logged[0]!.fields).toMatchObject({ security: true, reason: "unreadable" })
    expect(JSON.stringify(logged)).not.toContain(KEY)
  })

  it("caches a loaded key per tenant", async () => {
    await signAuditRow(ROW)
    await signAuditRow(ROW)
    expect(loads).toEqual([TENANT])
  })

  it("binds itself as the signer Enterprise modules reach through admin-console-core", async () => {
    core.unbindAuditRowSigner()
    bindConsoleAuditSigner()
    const signed = await core.signAuditRow(ROW)
    expect(signed.signature).toMatch(/^[0-9a-f]+$/)
    keyState.value = null
    clearAuditSigningKeyCache()
    await expect(core.signAuditRow(ROW)).rejects.toBeInstanceOf(AuditSigningKeyUnavailable)
  })
})
