export namespace Encryption {
  const ALGORITHM = "AES-GCM"
  const KEY_LENGTH = 256
  const IV_LENGTH = 12
  const TAG_LENGTH = 128

  export async function encrypt(plaintext: string, key: string): Promise<string> {
    const keyData = await deriveKeyMaterial(key)
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
    const encoder = new TextEncoder()

    const cryptoKey = await crypto.subtle.importKey("raw", keyData, { name: ALGORITHM }, false, ["encrypt"])

    const ciphertext = await crypto.subtle.encrypt(
      { name: ALGORITHM, iv, tagLength: TAG_LENGTH },
      cryptoKey,
      encoder.encode(plaintext),
    )

    const combined = new Uint8Array(iv.length + ciphertext.byteLength)
    combined.set(iv, 0)
    combined.set(new Uint8Array(ciphertext), iv.length)

    return arrayBufferToBase64(combined.buffer)
  }

  export async function decrypt(encrypted: string, key: string): Promise<string> {
    const keyData = await deriveKeyMaterial(key)
    const combined = base64ToArrayBuffer(encrypted)
    const combinedBytes = new Uint8Array(combined)

    const iv = combinedBytes.slice(0, IV_LENGTH)
    const ciphertext = combinedBytes.slice(IV_LENGTH)

    const cryptoKey = await crypto.subtle.importKey("raw", keyData, { name: ALGORITHM }, false, ["decrypt"])

    const plaintext = await crypto.subtle.decrypt({ name: ALGORITHM, iv, tagLength: TAG_LENGTH }, cryptoKey, ciphertext)

    return new TextDecoder().decode(plaintext)
  }

  async function deriveKeyMaterial(passphrase: string): Promise<ArrayBuffer> {
    if (passphrase.length < 32) {
      throw new Error("Encryption key must be at least 32 characters. " + "Generate with: openssl rand -hex 32")
    }
    const encoder = new TextEncoder()
    const data = encoder.encode(passphrase)
    return crypto.subtle.digest("SHA-256", data)
  }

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
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes.buffer
  }

  const TAG_BYTES = TAG_LENGTH / 8

  export class AuthenticationError extends Error {
    constructor() {
      super("AES-256-GCM authentication failed")
      this.name = "AuthenticationError"
    }
  }

  export async function encryptAad(plaintext: string, key: string, additionalData: Uint8Array): Promise<string> {
    assertBindingPresent(additionalData)
    const boundData = snapshotBinding(additionalData)
    const keyData = await deriveKeyMaterial(key)
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
    const encoder = new TextEncoder()

    const cryptoKey = await crypto.subtle.importKey("raw", keyData, { name: ALGORITHM }, false, ["encrypt"])

    const ciphertext = await crypto.subtle.encrypt(
      { name: ALGORITHM, iv, tagLength: TAG_LENGTH, additionalData: boundData },
      cryptoKey,
      encoder.encode(plaintext),
    )

    const combined = new Uint8Array(iv.length + ciphertext.byteLength)
    combined.set(iv, 0)
    combined.set(new Uint8Array(ciphertext), iv.length)

    return arrayBufferToBase64(combined.buffer)
  }

  export async function decryptAad(encrypted: string, key: string, additionalData: Uint8Array): Promise<string> {
    assertBindingPresent(additionalData)
    const boundData = snapshotBinding(additionalData)
    const keyData = await deriveKeyMaterial(key)
    const cryptoKey = await crypto.subtle.importKey("raw", keyData, { name: ALGORITHM }, false, ["decrypt"])

    try {
      const combinedBytes = new Uint8Array(base64ToArrayBuffer(encrypted))
      if (combinedBytes.length < IV_LENGTH + TAG_BYTES) {
        throw new AuthenticationError()
      }

      const iv = combinedBytes.slice(0, IV_LENGTH)
      const ciphertext = combinedBytes.slice(IV_LENGTH)

      const plaintext = await crypto.subtle.decrypt(
        { name: ALGORITHM, iv, tagLength: TAG_LENGTH, additionalData: boundData },
        cryptoKey,
        ciphertext,
      )

      return new TextDecoder().decode(plaintext)
    } catch {
      throw new AuthenticationError()
    }
  }

  function assertBindingPresent(additionalData: Uint8Array): void {
    if (additionalData.length === 0) {
      throw new Error("Additional authenticated data must not be empty: an empty binding is equivalent to no binding")
    }
  }

  function snapshotBinding(additionalData: Uint8Array): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(additionalData)
  }
}
