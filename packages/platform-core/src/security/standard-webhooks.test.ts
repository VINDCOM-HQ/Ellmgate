import { describe, expect, it } from "bun:test"
import {
  STANDARD_WEBHOOK_HEADERS,
  StandardWebhookSecretSchema,
  generateStandardWebhookSecret,
  signStandardWebhook,
  standardWebhookHeaders,
} from "./standard-webhooks"

const SPEC_VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestampSeconds: 1614265330,
  body: '{"test": 2432232314}',
}

describe("Standard Webhooks signing", () => {
  it("matches the published Standard Webhooks test vector", async () => {
    expect(await signStandardWebhook(SPEC_VECTOR)).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=")
  })

  it("builds the three Standard Webhooks headers from one signing input", async () => {
    expect(await standardWebhookHeaders(SPEC_VECTOR)).toEqual({
      [STANDARD_WEBHOOK_HEADERS.id]: SPEC_VECTOR.id,
      [STANDARD_WEBHOOK_HEADERS.timestamp]: "1614265330",
      [STANDARD_WEBHOOK_HEADERS.signature]: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    })
    expect(STANDARD_WEBHOOK_HEADERS).toEqual({
      id: "webhook-id",
      timestamp: "webhook-timestamp",
      signature: "webhook-signature",
    })
  })

  it("changes the signature when the id, timestamp or body changes", async () => {
    const base = await signStandardWebhook(SPEC_VECTOR)
    expect(await signStandardWebhook({ ...SPEC_VECTOR, id: "msg_other" })).not.toBe(base)
    expect(await signStandardWebhook({ ...SPEC_VECTOR, timestampSeconds: 1614265331 })).not.toBe(base)
    expect(await signStandardWebhook({ ...SPEC_VECTOR, body: '{"test":2432232314}' })).not.toBe(base)
  })

  it("generates whsec_ secrets carrying 32 random bytes", () => {
    const first = generateStandardWebhookSecret()
    const second = generateStandardWebhookSecret()
    expect(first).not.toBe(second)
    expect(StandardWebhookSecretSchema.safeParse(first).success).toBe(true)
    expect(atob(first.slice("whsec_".length))).toHaveLength(32)
  })

  it("rejects secrets without the prefix, with bad base64 or with too little key material", async () => {
    for (const secret of ["MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "whsec_not base64!", `whsec_${btoa("short")}`]) {
      expect(StandardWebhookSecretSchema.safeParse(secret).success).toBe(false)
      await expect(signStandardWebhook({ ...SPEC_VECTOR, secret })).rejects.toThrow("Invalid webhook signing secret")
    }
  })

  it("rejects ids and timestamps that are not valid Standard Webhooks values", async () => {
    await expect(signStandardWebhook({ ...SPEC_VECTOR, id: "" })).rejects.toThrow()
    await expect(signStandardWebhook({ ...SPEC_VECTOR, id: "a.b" })).rejects.toThrow()
    await expect(signStandardWebhook({ ...SPEC_VECTOR, timestampSeconds: -1 })).rejects.toThrow()
    await expect(signStandardWebhook({ ...SPEC_VECTOR, timestampSeconds: 1.5 })).rejects.toThrow()
  })
})
