import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import type { SealedFieldFamilies } from "@vindcom/platform-core/enterprise-contracts/sealed-field-families"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export const SEALED_FIELD_FAMILIES_SPECIFIER = "@vindcom/admin-console-enterprise/sealed-field-families"

export type EnterpriseSealedFieldFamilies =
  | { readonly kind: "absent" }
  | { readonly kind: "loaded"; readonly families: readonly SealedFieldFamilies.Descriptor[] }
  | { readonly kind: "failed" }

const sealedFieldFamiliesLoader = createCachedEnterpriseLoader<SealedFieldFamilies.ConsoleModule>(
  "sealed-field-families",
  async () => {
    const mod = await import("@vindcom/admin-console-enterprise/sealed-field-families")
    return mod.sealedFieldFamiliesConsole
  },
)

function moduleAbsent(error: unknown): boolean {
  if (!isEnterpriseEditionRequired(error)) return false
  return error.cause === undefined || isEnterpriseModuleAbsent(error.cause, SEALED_FIELD_FAMILIES_SPECIFIER)
}

export function optionalSealedFieldFamilies(
  load: () => Promise<SealedFieldFamilies.ConsoleModule>,
): () => Promise<EnterpriseSealedFieldFamilies> {
  return async () => {
    try {
      const loaded = await load()
      return { kind: "loaded", families: loaded.families }
    } catch (error) {
      return moduleAbsent(error) ? { kind: "absent" } : { kind: "failed" }
    }
  }
}

export const loadEnterpriseSealedFieldFamilies = optionalSealedFieldFamilies(() => sealedFieldFamiliesLoader.load())
