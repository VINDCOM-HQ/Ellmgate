import type { SealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"

export async function encryptTenantField(
  value: Record<string, unknown>,
  tenantId: string,
  family: SealedFieldFamily,
): Promise<string> {
  return sealTenantValue(family, tenantId, value)
}

export async function readTenantField<T = Record<string, unknown>>(
  encryptedValue: string | null | undefined,
  tenantId: string,
  fallback: T,
  family: SealedFieldFamily,
): Promise<T> {
  if (!encryptedValue) return fallback
  return openTenantValue<T>(family, tenantId, encryptedValue)
}
