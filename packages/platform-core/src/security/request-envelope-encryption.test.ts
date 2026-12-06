import { describe, expect, test } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { encryptLicenseRequestPayload } from "./request-envelope-encryption"

describe("encryptLicenseRequestPayload", () => {
  test("returns an encrypted envelope", async () => {
    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["encrypt", "decrypt"],
    )

    const exported = await crypto.subtle.exportKey("spki", keyPair.publicKey)
    const publicKey = btoa(String.fromCharCode(...new Uint8Array(exported)))

    const envelope = await encryptLicenseRequestPayload(publicKey, "test-key", {
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      tenantName: "Acme Corp",
      registrationToken: "a".repeat(64),
      registrantEmail: "admin@acme.example",
    })

    expect(License.EncryptedRequestEnvelopeSchema.safeParse(envelope).success).toBe(true)
  })
})
