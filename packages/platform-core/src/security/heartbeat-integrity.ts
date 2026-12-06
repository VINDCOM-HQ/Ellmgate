import { hkdfDerive } from "./hkdf"

export const HEARTBEAT_HMAC_HEADER = "X-Heartbeat-Signature"

function tenantHeartbeatInfo(tenantId: string): string {
  return `ellmgate:license:heartbeat:${tenantId}`
}

function hexToBuffer(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16)
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

async function importDerivedHmacKey(tenantApiKey: string, tenantId: string): Promise<CryptoKey> {
  const derivedHex = await hkdfDerive(tenantApiKey, tenantHeartbeatInfo(tenantId))
  return crypto.subtle.importKey("raw", hexToBuffer(derivedHex), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ])
}

export async function signHeartbeatPayload(payload: string, tenantApiKey: string, tenantId: string): Promise<string> {
  const key = await importDerivedHmacKey(tenantApiKey, tenantId)
  const data = new TextEncoder().encode(payload)
  const signature = await crypto.subtle.sign("HMAC", key, data)
  return bufferToHex(signature)
}

export async function verifyHeartbeatPayload(
  payload: string,
  signatureHex: string,
  tenantApiKey: string,
  tenantId: string,
): Promise<boolean> {
  const key = await importDerivedHmacKey(tenantApiKey, tenantId)
  const data = new TextEncoder().encode(payload)
  return crypto.subtle.verify("HMAC", key, hexToBuffer(signatureHex), data)
}
