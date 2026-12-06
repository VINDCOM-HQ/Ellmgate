import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"

type ServedOptions =
  | { readonly readable: true; readonly options: GatewayCatalogueApi.ModelOptions | undefined }
  | { readonly readable: false }

const SERVED_KEYS: ReadonlySet<string> = new Set(Object.keys(GatewayCatalogueApi.ModelOptions.shape))

export function servedModelOptions(stored: unknown, customModelsLicensed: boolean): ServedOptions {
  if (!customModelsLicensed) return { readable: true, options: undefined }
  const parsed = LlmConfig.ModelOptions.safeParse(stored)
  if (!parsed.success) return { readable: false }
  const enforced = Object.fromEntries(
    Object.entries(parsed.data).filter(([key, value]) => SERVED_KEYS.has(key) && value !== undefined),
  )
  if (Object.keys(enforced).length === 0) return { readable: true, options: undefined }
  const served = GatewayCatalogueApi.ModelOptions.safeParse(enforced)
  return served.success ? { readable: true, options: served.data } : { readable: false }
}

export function withModelOptions<T extends object>(
  entry: T,
  options: GatewayCatalogueApi.ModelOptions | undefined,
): T & { modelOptions?: GatewayCatalogueApi.ModelOptions } {
  return options ? { ...entry, modelOptions: options } : entry
}
