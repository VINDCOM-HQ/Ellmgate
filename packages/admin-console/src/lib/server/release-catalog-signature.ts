import { createHash, createPublicKey, verify } from "node:crypto"
import { z } from "zod"
import {
  MAX_SIGNED_RELEASE_CATALOG_BYTES,
  ReleaseCatalog,
  type ReleaseChannel,
  type ReleaseEdition,
  releaseCatalogIsCurrent,
} from "@vindcom/platform-core/version/release-catalog"

const KeyId = z.string().min(1).max(128)
const VerificationKeys = z.strictObject({
  keys: z.array(z.strictObject({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    kid: KeyId,
    x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    y: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })).min(1).max(8),
}).refine((value) => new Set(value.keys.map((key) => key.kid)).size === value.keys.length)

const ProtectedHeader = z.strictObject({
  alg: z.literal("ES256"),
  kid: KeyId,
  typ: z.string().max(128),
})

export type ReleaseCatalogKeys = z.infer<typeof VerificationKeys>
export type VerifiedReleaseCatalog = { readonly catalog: ReleaseCatalog; readonly payloadHash: string }

export function parseReleaseCatalogKeys(rawJson: string | undefined): ReleaseCatalogKeys | null {
  if (!rawJson || rawJson.length > 8192) return null

  try {
    const result = VerificationKeys.safeParse(JSON.parse(rawJson))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

function decodeSegment(encoded: string): Buffer {
  const decoded = Buffer.from(encoded, "base64url")
  if (!encoded || decoded.toString("base64url") !== encoded) throw new Error("Invalid compact encoding")
  return decoded
}

function decodeJson(decoded: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded))
}

export function verifyReleaseCatalog(
  signed: string,
  options: {
    readonly edition: ReleaseEdition
    readonly channel: ReleaseChannel
    readonly keys: ReleaseCatalogKeys
    readonly now: Date
  },
): VerifiedReleaseCatalog | null {
  if (signed.length > MAX_SIGNED_RELEASE_CATALOG_BYTES) return null
  const parts = signed.split(".")
  if (parts.length !== 3) return null
  const [encodedHeader, encodedPayload, encodedSignature] = parts
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null

  try {
    const header = ProtectedHeader.parse(decodeJson(decodeSegment(encodedHeader)))
    if (header.typ !== `application/vnd.ellmgate.${options.edition}-release-catalog+json`) return null
    const jwk = options.keys.keys.find((key) => key.kid === header.kid)
    const signature = decodeSegment(encodedSignature)
    if (!jwk || signature.byteLength !== 64) return null

    const key = createPublicKey({ key: jwk, format: "jwk" })
    const input = Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii")
    if (!verify("sha256", input, { key, dsaEncoding: "ieee-p1363" }, signature)) return null

    const payload = decodeSegment(encodedPayload)
    const catalog = ReleaseCatalog.parse(decodeJson(payload))
    if (
      catalog.edition !== options.edition ||
      catalog.channel !== options.channel ||
      !releaseCatalogIsCurrent(catalog, options.now)
    ) return null

    return { catalog, payloadHash: createHash("sha256").update(payload).digest("hex") }
  } catch {
    return null
  }
}
