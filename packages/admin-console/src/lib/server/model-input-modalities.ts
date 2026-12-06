import { z } from "zod"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"

type ModelInputModality = GatewayCatalogueApi.ModelInputModality

type CatalogueModelMeta = { modalities?: unknown } | null | undefined

const CatalogueInput = z.object({ input: z.array(z.unknown()) })

const KNOWN_ORDER: readonly ModelInputModality[] = GatewayCatalogueApi.ModelInputModality.options

const StoredOverride = z.object({ inputModalities: LlmConfig.ModelOptions.shape.inputModalities.unwrap() })

const StoredReasoning = z.object({ reasoning: z.boolean() })

function inKnownOrder(declared: ReadonlySet<unknown>): ModelInputModality[] | undefined {
  const known = KNOWN_ORDER.filter((modality) => declared.has(modality))
  return known.length === 0 ? undefined : known
}

export function toInputModalities(meta: CatalogueModelMeta): ModelInputModality[] | undefined {
  const parsed = CatalogueInput.safeParse(meta?.modalities)
  if (!parsed.success) return undefined
  return inKnownOrder(new Set(parsed.data.input))
}

export function overriddenInputModalities(modelOptions: unknown): ModelInputModality[] | undefined {
  const parsed = StoredOverride.safeParse(modelOptions)
  return parsed.success ? inKnownOrder(new Set(parsed.data.inputModalities)) : undefined
}

export function effectiveInputModalities(
  modelOptions: unknown,
  meta: CatalogueModelMeta,
): ModelInputModality[] | undefined {
  return overriddenInputModalities(modelOptions) ?? toInputModalities(meta)
}

export function modelReasoning(modelOptions: unknown): boolean | undefined {
  const parsed = StoredReasoning.safeParse(modelOptions)
  return parsed.success ? parsed.data.reasoning : undefined
}

export function withInputModalities<T extends object>(
  entry: T,
  inputModalities: ModelInputModality[] | undefined,
): T & { inputModalities?: ModelInputModality[] } {
  return inputModalities ? { ...entry, inputModalities } : entry
}

export function withReasoning<T extends object>(entry: T, reasoning: boolean | undefined): T & { reasoning?: boolean } {
  return reasoning === undefined ? entry : { ...entry, reasoning }
}
