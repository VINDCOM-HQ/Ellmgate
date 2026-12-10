import z from "zod"

export namespace AuditFingerprintWire {
  export const SCHEME = 2
  export const KEY_BYTES = 32
  export const MAX_VERSION = 1_000_000

  const BASE64URL_KEY = /^[A-Za-z0-9_-]{43}$/

  export const Version = z.number().int().min(1).max(MAX_VERSION)

  export const WireKey = z.strictObject({
    scheme: z.literal(SCHEME),
    version: Version,
    key: z.string().regex(BASE64URL_KEY),
  })
  export type WireKey = z.infer<typeof WireKey>
}
