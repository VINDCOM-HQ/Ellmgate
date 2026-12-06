import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { ApiError } from "#lib/server/api-utils.ts"
import type { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"

export const DEVICE_CREDENTIAL_INVALID_CODE = "device_credential_invalid"
export const DEVICE_CREDENTIAL_INVALID_MESSAGE =
  "This device credential is not valid. Remove the stored device credential and send a heartbeat to enrol again."

const DEVICE_SECRET_BYTES = 32

export interface DeviceCredential {
  id: string
  secret: string
}

export function generateDeviceCredential(): DeviceCredential {
  return { id: randomUUID(), secret: randomBytes(DEVICE_SECRET_BYTES).toString("base64url") }
}

export function hashDeviceSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex")
}

export function deviceSecretMatches(secret: string, storedHash: string | null): boolean {
  if (!storedHash) return false
  const presented = Buffer.from(hashDeviceSecret(secret), "hex")
  const stored = Buffer.from(storedHash, "hex")
  return presented.length === stored.length && timingSafeEqual(presented, stored)
}

export function presentedDeviceCredential(
  device: DeviceHeartbeat.PresentedDevice | undefined,
): DeviceCredential | null {
  return device ? { id: device.id.toLowerCase(), secret: device.secret } : null
}

export function invalidDeviceCredentialError(): ApiError {
  return new ApiError(403, DEVICE_CREDENTIAL_INVALID_MESSAGE, DEVICE_CREDENTIAL_INVALID_CODE)
}
