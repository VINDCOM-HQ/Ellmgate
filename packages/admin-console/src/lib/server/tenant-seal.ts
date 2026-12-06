import {
  decryptWithDek,
  decryptWithDekAad,
  encryptWithDek,
  encryptWithDekAad,
  parseEnvelope,
} from "#lib/server/envelope.ts"
import {
  registeredSealedFieldFamily,
  sealedFieldEnvelope,
  type SealedFieldFamily,
} from "#lib/server/sealed-field-families.ts"
import { tenantKeyRing, type TenantDataKey, type TenantKeyRing } from "#lib/server/tenant-dek.ts"

export type TenantSealOptions = {
  readonly aad?: Uint8Array
  readonly ring?: TenantKeyRing
}

export class SealedValueMalformedError extends Error {
  constructor() {
    super("Stored value is not a tenant data key envelope")
    this.name = "SealedValueMalformedError"
  }
}

function aadFor(family: SealedFieldFamily, aad: Uint8Array | undefined): Uint8Array | null {
  const envelope = sealedFieldEnvelope(family)
  if (envelope === "ek2" && !aad) throw new Error("This sealed field family binds additional authenticated data")
  if (envelope === "ek1" && aad) throw new Error("This sealed field family carries no additional authenticated data")
  return aad ?? null
}

export async function sealWithTenantKey(
  family: SealedFieldFamily,
  value: Record<string, unknown>,
  key: TenantDataKey,
  aad: Uint8Array | null,
): Promise<string> {
  const bound = aadFor(registeredSealedFieldFamily(family), aad ?? undefined)
  return bound
    ? encryptWithDekAad(value, key.dekHex, bound, key.version)
    : encryptWithDek(value, key.dekHex, key.version)
}

export async function openWithTenantKey<T>(
  family: SealedFieldFamily,
  ciphertext: string,
  dekHex: string,
  aad: Uint8Array | null,
): Promise<T> {
  const bound = aadFor(registeredSealedFieldFamily(family), aad ?? undefined)
  return bound ? decryptWithDekAad<T>(ciphertext, dekHex, bound) : decryptWithDek<T>(ciphertext, dekHex)
}

export function sealedKeyVersion(ciphertext: string): number {
  const parsed = parseEnvelope(ciphertext)
  if (!parsed) throw new SealedValueMalformedError()
  return parsed.keyVersion
}

export async function sealTenantValue(
  family: SealedFieldFamily,
  tenantId: string,
  value: Record<string, unknown>,
  options: TenantSealOptions = {},
): Promise<string> {
  const registered = registeredSealedFieldFamily(family)
  const key = await (options.ring ?? tenantKeyRing).active(tenantId)
  return sealWithTenantKey(registered, value, key, options.aad ?? null)
}

export async function openTenantValue<T = Record<string, unknown>>(
  family: SealedFieldFamily,
  tenantId: string,
  ciphertext: string,
  options: TenantSealOptions = {},
): Promise<T> {
  const registered = registeredSealedFieldFamily(family)
  const version = sealedKeyVersion(ciphertext)
  const dekHex = await (options.ring ?? tenantKeyRing).forVersion(tenantId, version)
  return openWithTenantKey<T>(registered, ciphertext, dekHex, options.aad ?? null)
}
