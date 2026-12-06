import { describe, expect, test } from "bun:test"
import { generateActivationRegistrationToken } from "./activation-registration-token"

describe("generateActivationRegistrationToken", () => {
  test("returns 64-character lowercase hex", () => {
    const token = generateActivationRegistrationToken()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
  })

  test("generates unique values", () => {
    const first = generateActivationRegistrationToken()
    const second = generateActivationRegistrationToken()
    expect(first).not.toBe(second)
  })
})

describe("SelfRegisterRequestSchema", () => {
  test("accepts valid self-registration payload", async () => {
    const { License } = await import("@vindcom/platform-core/schemas/license")
    const result = License.SelfRegisterRequestSchema.safeParse({
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      tenantName: "Acme Corp",
      registrationToken: "a".repeat(64),
    })
    expect(result.success).toBe(true)
  })

  test("rejects invalid registration token format", async () => {
    const { License } = await import("@vindcom/platform-core/schemas/license")
    const result = License.SelfRegisterRequestSchema.safeParse({
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      tenantName: "Acme Corp",
      registrationToken: "too-short",
    })
    expect(result.success).toBe(false)
  })
})
