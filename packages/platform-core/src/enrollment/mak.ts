import z from "zod"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace MachineAttestationKey {
  export const COORDINATE_BYTES = 32
  export const SIGNATURE_BYTES = 64
  export const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const
  export const SIGNATURE_ALGORITHM = { name: "ECDSA", hash: "SHA-256" } as const

  const FIELD_PRIME = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff")
  const CURVE_B = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b")

  function coordinate(value: string): bigint | null {
    const bytes = EnrollmentProtocol.decodeFixed(value, COORDINATE_BYTES)
    if (!bytes) return null
    return BigInt(`0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`)
  }

  function modP(value: bigint): bigint {
    const reduced = value % FIELD_PRIME
    return reduced < 0n ? reduced + FIELD_PRIME : reduced
  }

  export function isOnCurve(x: string, y: string): boolean {
    const px = coordinate(x)
    const py = coordinate(y)
    if (px === null || py === null || px >= FIELD_PRIME || py >= FIELD_PRIME) return false
    const left = modP(py * py)
    const right = modP(px * px * px - 3n * px + CURVE_B)
    return left === right
  }

  const Coordinate = z.string().refine((value) => EnrollmentProtocol.decodeFixed(value, COORDINATE_BYTES) !== null, {
    message: "Expected a 32-byte base64url P-256 coordinate",
  })

  export const Protection = z.enum(["tpm", "software"])
  export type Protection = z.infer<typeof Protection>

  export const PublicKey = z
    .strictObject({ kty: z.literal("EC"), crv: z.literal("P-256"), x: Coordinate, y: Coordinate })
    .refine((key) => isOnCurve(key.x, key.y), { message: "The MAK public key is not a point on P-256" })
  export type PublicKey = z.infer<typeof PublicKey>

  export const Signature = z
    .string()
    .refine((value) => EnrollmentProtocol.decodeFixed(value, SIGNATURE_BYTES) !== null, {
      message: "Expected a 64-byte IEEE P1363 ES256 signature",
    })

  export function thumbprintInput(key: PublicKey): string {
    return `{"crv":"P-256","kty":"EC","x":"${key.x}","y":"${key.y}"}`
  }

  export async function thumbprint(key: PublicKey): Promise<string> {
    if (!isOnCurve(key.x, key.y)) throw new Error("MAK public key is malformed")
    const digest = await crypto.subtle.digest("SHA-256", EnrollmentProtocol.utf8(thumbprintInput(key)))
    return ConfigSignature.base64UrlEncode(new Uint8Array(digest))
  }

  export async function verify(key: PublicKey, signature: string, message: string): Promise<boolean> {
    const bytes = EnrollmentProtocol.decodeFixed(signature, SIGNATURE_BYTES)
    if (!bytes || !isOnCurve(key.x, key.y)) return false
    try {
      const imported = await crypto.subtle.importKey(
        "jwk",
        { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
        ALGORITHM,
        false,
        ["verify"],
      )
      return await crypto.subtle.verify(
        SIGNATURE_ALGORITHM,
        imported,
        EnrollmentProtocol.toArrayBuffer(bytes),
        EnrollmentProtocol.utf8(message),
      )
    } catch {
      return false
    }
  }

  export async function sign(privateKey: ConfigSignature.SigningKey, message: string): Promise<string> {
    const signature = new Uint8Array(
      await crypto.subtle.sign(SIGNATURE_ALGORITHM, privateKey, EnrollmentProtocol.utf8(message)),
    )
    if (signature.length !== SIGNATURE_BYTES) throw new Error("MAK signature is not IEEE P1363")
    return ConfigSignature.base64UrlEncode(signature)
  }
}
