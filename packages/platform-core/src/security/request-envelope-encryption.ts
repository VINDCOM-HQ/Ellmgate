import type { License } from "@vindcom/platform-core/schemas/license"

const RSA_ALGORITHM = {
  name: "RSA-OAEP",
  hash: "SHA-256",
} as const

const AES_ALGORITHM = "AES-GCM"
const AES_IV_LENGTH = 12
const AES_TAG_LENGTH = 128

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ""
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes.buffer
}

async function importPublicKey(publicKeySpkiBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("spki", base64ToArrayBuffer(publicKeySpkiBase64), RSA_ALGORITHM, false, ["encrypt"])
}

export async function encryptLicenseRequestPayload(
  publicKeySpkiBase64: string,
  keyId: string,
  payload: License.EnterpriseLicenseRequestPayload,
): Promise<License.EncryptedRequestEnvelope> {
  const publicKey = await importPublicKey(publicKeySpkiBase64)
  const plaintext = JSON.stringify(payload)
  const aesKeyBytes = crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(AES_IV_LENGTH))
  const encoder = new TextEncoder()

  const aesKey = await crypto.subtle.importKey("raw", aesKeyBytes, { name: AES_ALGORITHM }, false, ["encrypt"])
  const ciphertextBuffer = await crypto.subtle.encrypt(
    { name: AES_ALGORITHM, iv, tagLength: AES_TAG_LENGTH },
    aesKey,
    encoder.encode(plaintext),
  )

  const encryptedKeyBuffer = await crypto.subtle.encrypt(RSA_ALGORITHM, publicKey, aesKeyBytes)

  return {
    keyId,
    encryptedKey: arrayBufferToBase64(encryptedKeyBuffer),
    iv: arrayBufferToBase64(iv.buffer),
    ciphertext: arrayBufferToBase64(ciphertextBuffer),
  }
}
