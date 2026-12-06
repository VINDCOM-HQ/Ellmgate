import { z } from "zod"
import { isEnvelopeV2 } from "#lib/server/envelope.ts"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"
import type { SealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"

export const TENANT_CREDENTIAL_PURPOSE = "tenant-credential"

export const TenantCredentialField = z.enum([
  "tenant_api_key",
  "license_key",
  "activation_registration_token",
  "enrollment_key",
])
export type TenantCredentialField = z.infer<typeof TenantCredentialField>

export const TENANT_CREDENTIAL_FAMILY: Readonly<Record<TenantCredentialField, SealedFieldFamily>> = {
  tenant_api_key: "tenant.tenant_api_key",
  license_key: "tenant.license_key",
  activation_registration_token: "tenant.activation_registration_token",
  enrollment_key: "enrollment_token.enrollment_key",
}

export type TenantCredentialRef = {
  readonly tenantId: string
  readonly field: TenantCredentialField
  readonly recordId?: string
}

const SealedCredentialPayload = z.strictObject({ value: z.string().min(1) })

export class TenantCredentialUnreadableError extends Error {
  constructor(readonly field: TenantCredentialField) {
    super("Stored credential could not be read")
    this.name = "TenantCredentialUnreadableError"
  }
}

export function tenantCredentialAad(ref: TenantCredentialRef): Uint8Array {
  const base = { tenant: ref.tenantId, purpose: TENANT_CREDENTIAL_PURPOSE, field: ref.field }
  return encodeSealedFieldAad(ref.recordId ? { ...base, record: ref.recordId } : base)
}

export function isSealedTenantCredential(ciphertext: string | null | undefined): boolean {
  return isEnvelopeV2(ciphertext)
}

export async function sealTenantCredential(value: string, ref: TenantCredentialRef): Promise<string> {
  return sealTenantValue(
    TENANT_CREDENTIAL_FAMILY[ref.field],
    ref.tenantId,
    { value },
    { aad: tenantCredentialAad(ref) },
  )
}

export async function openTenantCredential(ciphertext: string, ref: TenantCredentialRef): Promise<string> {
  if (!isSealedTenantCredential(ciphertext)) throw new TenantCredentialUnreadableError(ref.field)
  try {
    const payload = await openTenantValue<unknown>(TENANT_CREDENTIAL_FAMILY[ref.field], ref.tenantId, ciphertext, {
      aad: tenantCredentialAad(ref),
    })
    return SealedCredentialPayload.parse(payload).value
  } catch {
    throw new TenantCredentialUnreadableError(ref.field)
  }
}
