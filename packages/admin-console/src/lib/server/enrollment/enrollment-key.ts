import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { openTenantCredential, sealTenantCredential } from "#lib/server/tenant-credential-seal.ts"

export const ENROLLMENT_KEY_FIELD = "enrollment_key"

export async function sealEnrollmentKey(tenantId: string, tokenId: string, key: Uint8Array): Promise<string> {
  if (key.length !== EnrollmentProtocol.KEY_BYTES) throw new Error("Enrolment key is malformed")
  return sealTenantCredential(ConfigSignature.base64UrlEncode(key), {
    tenantId,
    field: ENROLLMENT_KEY_FIELD,
    recordId: tokenId,
  })
}

export async function openEnrollmentKey(token: {
  readonly id: string
  readonly tenantId: string
  readonly enrollmentKeyEnc: string | null
}): Promise<Uint8Array> {
  if (!token.enrollmentKeyEnc) throw new Error("Enrolment token has no key")
  const encoded = await openTenantCredential(token.enrollmentKeyEnc, {
    tenantId: token.tenantId,
    field: ENROLLMENT_KEY_FIELD,
    recordId: token.id,
  })
  const key = EnrollmentProtocol.decodeFixed(encoded, EnrollmentProtocol.KEY_BYTES)
  if (!key) throw new Error("Enrolment key is malformed")
  return key
}
