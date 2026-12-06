export namespace ConfigIntegrity {
  const ALGORITHM = "SHA-256"

  export async function sign(content: string, key: string): Promise<string> {
    const encoder = new TextEncoder()
    const keyData = encoder.encode(key)
    const contentData = encoder.encode(content)

    const cryptoKey = await crypto.subtle.importKey("raw", keyData, { name: "HMAC", hash: ALGORITHM }, false, ["sign"])

    const signature = await crypto.subtle.sign("HMAC", cryptoKey, contentData)
    return arrayBufferToHex(signature)
  }

  export async function verify(content: string, signature: string, key: string): Promise<boolean> {
    const expected = await sign(content, key)
    return timingSafeEqual(expected, signature)
  }

  function arrayBufferToHex(buffer: ArrayBuffer): string {
    return Array.from(new Uint8Array(buffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  }

  function timingSafeEqual(a: string, b: string): boolean {
    const encoder = new TextEncoder()
    const aBytes = encoder.encode(a)
    const bBytes = encoder.encode(b)

    const maxLen = Math.max(aBytes.length, bBytes.length)
    const aPadded = new Uint8Array(maxLen)
    const bPadded = new Uint8Array(maxLen)
    aPadded.set(aBytes)
    bPadded.set(bBytes)

    let result = aBytes.length ^ bBytes.length
    for (let i = 0; i < maxLen; i++) {
      result |= aPadded[i]! ^ bPadded[i]!
    }
    return result === 0
  }
}
