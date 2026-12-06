import { describe, expect, it } from "bun:test"
import { HEARTBEAT_HMAC_HEADER, signHeartbeatPayload, verifyHeartbeatPayload } from "./heartbeat-integrity"

describe("HeartbeatIntegrity", () => {
  const tenantApiKey = "test-tenant-api-key-for-hmac-tests-0123456789"
  const tenantId = "550e8400-e29b-41d4-a716-446655440000"
  const payload = JSON.stringify({ tenantId, currentSeatCount: 10 })

  it("exports the heartbeat signature header name", () => {
    expect(HEARTBEAT_HMAC_HEADER).toBe("X-Heartbeat-Signature")
  })

  it("signs and verifies heartbeat payloads with the tenant API key", async () => {
    const signature = await signHeartbeatPayload(payload, tenantApiKey, tenantId)
    expect(signature).toMatch(/^[0-9a-f]{64}$/)

    const valid = await verifyHeartbeatPayload(payload, signature, tenantApiKey, tenantId)
    expect(valid).toBe(true)
  })

  it("rejects tampered payloads", async () => {
    const signature = await signHeartbeatPayload(payload, tenantApiKey, tenantId)
    const tampered = JSON.stringify({ tenantId, currentSeatCount: 9999 })

    const valid = await verifyHeartbeatPayload(tampered, signature, tenantApiKey, tenantId)
    expect(valid).toBe(false)
  })

  it("rejects signatures from a different tenant API key", async () => {
    const signature = await signHeartbeatPayload(payload, tenantApiKey, tenantId)
    const otherApiKey = "test-other-tenant-api-key-for-hmac-tests-9876543210"

    const valid = await verifyHeartbeatPayload(payload, signature, otherApiKey, tenantId)
    expect(valid).toBe(false)
  })

  it("rejects signatures for a different tenant id", async () => {
    const signature = await signHeartbeatPayload(payload, tenantApiKey, tenantId)
    const otherTenantId = "660e8400-e29b-41d4-a716-446655440000"

    const valid = await verifyHeartbeatPayload(payload, signature, tenantApiKey, otherTenantId)
    expect(valid).toBe(false)
  })
})

describe("HeartbeatIntegrity known-answer vector shared with the activation server", () => {
  const vectorTenantId = "11111111-2222-4333-8444-555555555555"
  const vectorApiKey = `ellmgate_${"5a".repeat(32)}`
  const vectorBody = JSON.stringify({
    licenseKey: "IRB-ENTERPRISE-VECTOR.SIGNATURE",
    tenantId: vectorTenantId,
    currentSeatCount: 3,
    adminConsoleVersion: "2.4.0",
    sentAt: "2026-06-01T00:00:00.000Z",
  })
  const vectorSignature = "1950f028ee62d4f5ddcecbeb66dad6eec1f59938b531882e965e531919231d6a"

  it("signs the vector body to the published signature", async () => {
    expect(await signHeartbeatPayload(vectorBody, vectorApiKey, vectorTenantId)).toBe(vectorSignature)
  })

  it("verifies the published signature", async () => {
    expect(await verifyHeartbeatPayload(vectorBody, vectorSignature, vectorApiKey, vectorTenantId)).toBe(true)
  })
})
