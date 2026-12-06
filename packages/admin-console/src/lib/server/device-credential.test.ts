import { describe, expect, it } from "bun:test"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import {
  deviceSecretMatches,
  generateDeviceCredential,
  hashDeviceSecret,
  presentedDeviceCredential,
} from "./device-credential"

describe("device credential", () => {
  it("generates a UUID device id and a 256-bit base64url secret, unique per call", () => {
    const first = generateDeviceCredential()
    const second = generateDeviceCredential()
    expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(Buffer.from(first.secret, "base64url")).toHaveLength(32)
    expect(first.secret).not.toBe(second.secret)
    expect(first.id).not.toBe(second.id)
  })

  it("stores only a hash and verifies in constant time", () => {
    const { secret } = generateDeviceCredential()
    const hash = hashDeviceSecret(secret)
    expect(hash).not.toContain(secret)
    expect(hash).toHaveLength(64)
    expect(deviceSecretMatches(secret, hash)).toBe(true)
    expect(deviceSecretMatches(generateDeviceCredential().secret, hash)).toBe(false)
    expect(deviceSecretMatches(secret, null)).toBe(false)
    expect(deviceSecretMatches(secret, "abcd")).toBe(false)
  })

  it("takes the credential from the heartbeat body, lower-casing the id, or none", () => {
    const credential = generateDeviceCredential()
    expect(presentedDeviceCredential(undefined)).toBeNull()
    expect(presentedDeviceCredential({ id: credential.id.toUpperCase(), secret: credential.secret })).toEqual(
      credential,
    )
  })

  it("issues credentials the heartbeat body schema accepts, and refuses a partial or malformed one", () => {
    const credential = generateDeviceCredential()
    expect(DeviceHeartbeat.PresentedDevice.safeParse(credential).success).toBe(true)
    for (const device of [
      { id: credential.id },
      { secret: credential.secret },
      { id: "../etc", secret: credential.secret },
      { id: credential.id, secret: "short" },
    ]) {
      expect(DeviceHeartbeat.PresentedDevice.safeParse(device).success).toBe(false)
    }
  })
})
