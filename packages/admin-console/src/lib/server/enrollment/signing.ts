import { nowMs } from "@vindcom/admin-console-core/clock"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { loadSigningMaterial } from "#lib/server/config-signing-keys.ts"
import type { EnrollmentSigner } from "./enroll-service"

export const GATEWAY_REVOCATION_AUDIENCE = "gateway"

export async function loadEnrollmentSigner(tenantId: string): Promise<EnrollmentSigner> {
  const material = await loadSigningMaterial(tenantId)
  return {
    key: { kid: material.kid, publicKey: material.publicKey },
    ...(material.next ? { next: material.next } : {}),
    chain: material.chain,
    sign: (input) =>
      ConfigSignature.sign({
        nowSeconds: Math.floor(nowMs() / 1000),
        privateKey: material.privateKey,
        kid: material.kid,
        typ: "enrollment",
        tenantId,
        userId: input.enrollmentId,
        version: input.version,
        rawBody: input.rawBody,
        nonce: input.nonce,
        audience: input.audience,
        ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
        next: material.next,
        chain: material.chain,
        recovery: material.recovery,
      }),
  }
}

export async function signRevocation(input: {
  readonly tenantId: string
  readonly principal: string
  readonly audience: string
  readonly nonce?: string
  readonly rawBody: string
  readonly version?: string
}): Promise<string> {
  const material = await loadSigningMaterial(input.tenantId)
  return ConfigSignature.sign({
    nowSeconds: Math.floor(nowMs() / 1000),
    privateKey: material.privateKey,
    kid: material.kid,
    typ: "revocation",
    tenantId: input.tenantId,
    userId: input.principal,
    version: input.version ?? EnrollmentProtocol.REVOCATION_VERSION_LABEL,
    rawBody: input.rawBody,
    nonce: input.nonce,
    audience: input.audience,
    ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
    next: material.next,
    chain: material.chain,
    recovery: material.recovery,
  })
}
