import { SealedFieldFamilies } from "@vindcom/platform-core/enterprise-contracts/sealed-field-families"
import {
  EnterpriseSealedFieldFamily,
  SealedFieldFamily,
  sealedFieldEnvelope,
} from "#lib/server/sealed-field-families.ts"
import {
  loadEnterpriseSealedFieldFamilies,
  type EnterpriseSealedFieldFamilies,
} from "#lib/server/enterprise/loaders/sealed-field-families.ts"
import { COMMUNITY_SEALED_FIELD_FAMILIES } from "./community-families"
import type { SealedFieldFamilyDescriptor } from "./descriptor"

export type FamilyBlock = "enterprise_families_unavailable" | "family_descriptor_invalid" | "family_descriptor_missing"

export type FamilyLoad =
  | { readonly kind: "ready"; readonly descriptors: readonly SealedFieldFamilyDescriptor[] }
  | { readonly kind: "blocked"; readonly reason: FamilyBlock }

function validDescriptor(descriptor: SealedFieldFamilyDescriptor): boolean {
  const shape = SealedFieldFamilies.Shape.safeParse(shapeOnly(descriptor))
  const family = SealedFieldFamily.safeParse(descriptor.family)
  if (!shape.success || !family.success) return false
  if (sealedFieldEnvelope(family.data) !== descriptor.envelope) return false
  return (descriptor.envelope === "ek2") === (descriptor.aad !== null)
}

function shapeOnly(descriptor: SealedFieldFamilyDescriptor): SealedFieldFamilies.Shape {
  const { aad: _aad, ...shape } = descriptor
  return shape
}

export function mergeSealedFieldFamilies(
  community: readonly SealedFieldFamilyDescriptor[],
  enterprise: EnterpriseSealedFieldFamilies,
): FamilyLoad {
  if (enterprise.kind === "failed") return { kind: "blocked", reason: "enterprise_families_unavailable" }
  const supplied = enterprise.kind === "loaded" ? enterprise.families : []
  const all = [...community, ...supplied]
  const invalid = all.some((descriptor) => !validDescriptor(descriptor))
  const enterpriseOwnsOnlySeamFamilies = supplied.every(
    (descriptor) => EnterpriseSealedFieldFamily.safeParse(descriptor.family).success,
  )
  const names = all.map((descriptor) => descriptor.family)
  if (invalid || !enterpriseOwnsOnlySeamFamilies || new Set(names).size !== names.length) {
    return { kind: "blocked", reason: "family_descriptor_invalid" }
  }
  const missingSeam =
    enterprise.kind === "loaded" && EnterpriseSealedFieldFamily.options.some((family) => !names.includes(family))
  if (missingSeam) return { kind: "blocked", reason: "family_descriptor_missing" }
  return { kind: "ready", descriptors: all.map((descriptor) => ({ ...shapeOnly(descriptor), aad: descriptor.aad })) }
}

export async function loadSealedFieldFamilies(): Promise<FamilyLoad> {
  return mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, await loadEnterpriseSealedFieldFamilies())
}
