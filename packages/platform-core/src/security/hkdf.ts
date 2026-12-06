export async function hkdfDerive(inputKeyMaterial: string, info: string, lengthBits: number = 256): Promise<string> {
  const encoder = new TextEncoder()

  const ikm = await crypto.subtle.importKey("raw", encoder.encode(inputKeyMaterial), "HKDF", false, ["deriveBits"])

  const derived = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(info),
    },
    ikm,
    lengthBits,
  )

  return Array.from(new Uint8Array(derived), (b) => b.toString(16).padStart(2, "0")).join("")
}
