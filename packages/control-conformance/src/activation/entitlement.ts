import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto"
import { z } from "zod"

export const ENTITLEMENT_FEATURES = [
  "dataProtection",
  "basicSecretScanning",
  "advisor",
  "evaluations",
  "observability",
] as const

export const ENTITLEMENT_MODULES = ["advisor", "data-protection", "observability"] as const

export const EntitlementGrants = z.strictObject({
  features: z.array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/)).default([]),
  modules: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).default([]),
})
export type EntitlementGrants = z.infer<typeof EntitlementGrants>

export const NO_GRANTS: EntitlementGrants = { features: [], modules: [] }

export function parseGrants(raw: string | undefined): EntitlementGrants {
  if (raw === undefined) return NO_GRANTS
  return EntitlementGrants.parse(JSON.parse(raw))
}

const TOKEN_LIFETIME_MS = 3600 * 1000
const ISSUED_SKEW_MS = 60 * 1000

export type EntitlementKeyPair = { readonly privateKeyPem: string; readonly publicKeyPem: string }

export type SignedEntitlement = {
  readonly token: { readonly payload: string; readonly signature: string; readonly kid: string }
  readonly expiresAt: string
}

export function generateEntitlementKeyPair(): EntitlementKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  }
}

export function publicKeyFor(privateKeyPem: string): KeyObject {
  return createPublicKey(createPrivateKey(privateKeyPem))
}

export type EntitlementTier = "community" | "enterprise"

export function mintEntitlement(input: {
  readonly privateKeyPem: string
  readonly tenantId: string
  readonly now: number
  readonly kid: string
  readonly tier?: EntitlementTier
  readonly grants?: EntitlementGrants
}): SignedEntitlement {
  const enterprise = (input.tier ?? "enterprise") === "enterprise"
  const grants = input.grants ?? NO_GRANTS
  const modules = [...new Set([...ENTITLEMENT_MODULES, ...grants.modules])]
  const features = [...new Set([...ENTITLEMENT_FEATURES, ...grants.features])]
  const expiresAt = new Date(input.now + TOKEN_LIFETIME_MS).toISOString()
  const claims = {
    v: 1,
    tenantId: input.tenantId,
    deploymentId: input.kid,
    tier: enterprise ? "enterprise" : "community",
    modules: enterprise ? modules : [],
    features: Object.fromEntries(features.map((feature) => [feature, enterprise])),
    issuedAt: new Date(input.now - ISSUED_SKEW_MS).toISOString(),
    expiresAt,
    nonce: randomUUID(),
  }
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url")
  const signature = sign(null, Buffer.from(payload, "utf8"), createPrivateKey(input.privateKeyPem)).toString(
    "base64url",
  )
  return { token: { payload, signature, kid: input.kid }, expiresAt }
}
