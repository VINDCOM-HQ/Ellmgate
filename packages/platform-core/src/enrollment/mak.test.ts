import { describe, expect, test } from "bun:test"
import path from "path"
import z from "zod"
import { MachineAttestationKey } from "./mak"

const FIXTURES = path.join(import.meta.dir, "../../test/fixtures/enrollment")

const Jwk = z.strictObject({ kty: z.string(), crv: z.string(), x: z.string(), y: z.string() })

const Vectors = z.object({
  mak: z.object({ dHex: z.string(), pub: Jwk, thumbprintInput: z.string(), thumbprint: z.string() }),
  otherMak: z.object({ pub: Jwk, thumbprint: z.string() }),
  registration: z.object({ makCosign: z.object({ message: z.string(), signature: z.string() }) }),
})

const EcdsaFile = z.strictObject({
  publicKey: Jwk,
  cases: z.array(z.strictObject({ name: z.string(), message: z.string(), signature: z.string(), valid: z.boolean() })),
})

const vectors = Vectors.parse(await Bun.file(path.join(FIXTURES, "user-key-vectors.json")).json())
const ecdsa = EcdsaFile.parse(await Bun.file(path.join(FIXTURES, "user-key-ecdsa.json")).json())

async function importMak(dHex: string, pub: z.infer<typeof Jwk>) {
  const d = Buffer.from(dHex, "hex").toString("base64url")
  return crypto.subtle.importKey("jwk", { ...pub, d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
}

describe("MAK public key", () => {
  test("accepts the vector key and computes its RFC 7638 thumbprint", async () => {
    const pub = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    expect(MachineAttestationKey.thumbprintInput(pub)).toBe(vectors.mak.thumbprintInput)
    expect(await MachineAttestationKey.thumbprint(pub)).toBe(vectors.mak.thumbprint)
    expect(await MachineAttestationKey.thumbprint(MachineAttestationKey.PublicKey.parse(vectors.otherMak.pub))).toBe(
      vectors.otherMak.thumbprint,
    )
  })

  test("checks that the point is on P-256", () => {
    expect(MachineAttestationKey.isOnCurve(vectors.mak.pub.x, vectors.mak.pub.y)).toBe(true)
    expect(MachineAttestationKey.isOnCurve(vectors.mak.pub.y, vectors.mak.pub.x)).toBe(false)
    expect(MachineAttestationKey.isOnCurve("A".repeat(43), "A".repeat(43))).toBe(false)
    expect(MachineAttestationKey.isOnCurve("short", vectors.mak.pub.y)).toBe(false)
  })
})

describe("user-key-ecdsa.json", () => {
  const pub = MachineAttestationKey.PublicKey.parse(ecdsa.publicKey)
  for (const entry of ecdsa.cases) {
    test(`${entry.valid ? "accepts" : "rejects"} ${entry.name}`, async () => {
      expect(await MachineAttestationKey.verify(pub, entry.signature, entry.message)).toBe(entry.valid)
    })
  }
})

describe("MAK signing", () => {
  test("produces a 64-byte P1363 signature that verifies and is bound to its message", async () => {
    const privateKey = await importMak(vectors.mak.dHex, vectors.mak.pub)
    const pub = MachineAttestationKey.PublicKey.parse(vectors.mak.pub)
    const message = vectors.registration.makCosign.message
    const signature = await MachineAttestationKey.sign(privateKey, message)
    expect(signature).toMatch(/^[A-Za-z0-9_-]{86}$/)
    expect(MachineAttestationKey.Signature.safeParse(signature).success).toBe(true)
    expect(await MachineAttestationKey.verify(pub, signature, message)).toBe(true)
    expect(await MachineAttestationKey.verify(pub, signature, `${message}x`)).toBe(false)
  })

  test("a signature never verifies under a malformed key", async () => {
    const message = vectors.registration.makCosign.message
    const signature = vectors.registration.makCosign.signature
    const broken: MachineAttestationKey.PublicKey = {
      kty: "EC",
      crv: "P-256",
      x: vectors.mak.pub.x,
      y: vectors.mak.pub.x,
    }
    expect(await MachineAttestationKey.verify(broken, signature, message)).toBe(false)
  })
})
