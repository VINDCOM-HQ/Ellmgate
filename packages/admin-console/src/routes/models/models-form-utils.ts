import { z } from "zod"
import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"

export interface ProviderConfig {
  hasApiKey?: boolean
  baseURL?: string
  hasOllamaCa?: boolean
  ollamaTransport?: "openai-compatible" | "native"
  ollamaContextTokens?: number | null
  ollamaCaPem?: string | null
  [key: string]: unknown
}

export interface ModelPricingRates {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion: number
}

export interface PricingOverride {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion?: number
  cacheWritePerMillion?: number
}

export type CataloguePricingSource = "models_dev" | "known_embedding"

export type EffectivePricingSource = "admin_override" | CataloguePricingSource | "none"

export interface EffectivePricing {
  rates: ModelPricingRates | null
  source: EffectivePricingSource
}

export interface LlmConfig {
  id: string
  providerId: string
  modelId: string
  modelType: ModelType
  enabled: boolean
  providerConfig: ProviderConfig
  allowedRoleIds: string[]
  pricing: PricingOverride | null
  effectivePricing?: EffectivePricing
  modelOptions: Record<string, unknown>
}

export type ModelAuthType = "api_key"

export const MODEL_AUTH_TYPE_OPTIONS: ReadonlyArray<{ value: ModelAuthType; label: string }> = [
  { value: "api_key", label: "API Key" },
]

export type ReasoningMode = "auto" | "on" | "off"

export type InputModality = (typeof INPUT_MODALITY_ORDER)[number]

export const INPUT_MODALITY_ORDER = ["text", "image", "pdf", "audio", "video"] as const

export const INPUT_MODALITY_LABELS: Readonly<Record<InputModality, string>> = {
  text: "Text",
  image: "Images",
  pdf: "PDF files",
  audio: "Audio",
  video: "Video",
}

export const REASONING_MODE_OPTIONS: ReadonlyArray<{ value: ReasoningMode; label: string }> = [
  { value: "auto", label: "Decide from the model id" },
  { value: "on", label: "Reasoning model: send the effort" },
  { value: "off", label: "Not a reasoning model: never send the effort" },
]

function knownModalities(values: readonly unknown[]): InputModality[] {
  const chosen = new Set<unknown>(["text", ...values])
  return INPUT_MODALITY_ORDER.filter((modality) => chosen.has(modality))
}

export function capabilityOptions(form: Pick<ModelForm, "reasoning" | "inputModalitiesOverride" | "inputModalities">): {
  reasoning?: boolean
  inputModalities?: InputModality[]
} {
  return {
    ...(form.reasoning === "auto" ? {} : { reasoning: form.reasoning === "on" }),
    ...(form.inputModalitiesOverride ? { inputModalities: knownModalities(form.inputModalities) } : {}),
  }
}

export function capabilityFieldsFrom(
  stored: Record<string, unknown>,
  catalogue: readonly string[],
): Pick<ModelForm, "reasoning" | "inputModalitiesOverride" | "inputModalities"> {
  const override = Array.isArray(stored.inputModalities) ? stored.inputModalities : null
  return {
    reasoning: stored.reasoning === true ? "on" : stored.reasoning === false ? "off" : "auto",
    inputModalitiesOverride: override !== null,
    inputModalities: knownModalities(override ?? catalogue),
  }
}

export interface ModelForm {
  modelType: ModelType
  providerId: string
  providerIsCustom: boolean
  modelId: string
  enabled: boolean
  isSmallModel: boolean
  reasoning: ReasoningMode
  inputModalitiesOverride: boolean
  inputModalities: InputModality[]
  apiKey: string
  hasExistingKey: boolean
  replacingKey: boolean
  baseURL: string
  ollamaTransport: "openai-compatible" | "native"
  ollamaContextTokens: string
  ollamaCaPem: string
  ollamaCaConfigured: boolean
  usePrivateOllamaCa: boolean
  apiVersion: string
  selectedRoleIds: string[]
  pricingOverride: boolean
  pricingInput: string
  pricingOutput: string
  pricingCacheRead: string
  pricingCacheWrite: string
  authType: ModelAuthType
  showModelOptions: boolean
  maxOutputTokens: string
  temperatureMin: string
  temperatureMax: string
  temperatureDefault: string
  topP: string
  topK: string
  stopSequences: string
  frequencyPenalty: string
  presencePenalty: string
  seed: string
  responseFormatPolicy: "" | "text" | "json"
  serviceTier: "" | "auto" | "default" | "flex"
  anthropicInferenceGeo: "" | "us" | "global"
  bedrockGeoPrefix: "" | "global" | "us" | "us-gov" | "eu" | "apac" | "au" | "ca" | "jp"
  openaiRegion: string
  bedrockRegion: string
  mistralSafePrompt: "" | "true" | "false"
  cohereSafetyMode: "" | "CONTEXTUAL" | "STRICT" | "OFF"
  googleSafety_harassment: string
  googleSafety_hate: string
  googleSafety_sexual: string
  googleSafety_dangerous: string
  googleSafety_civic: string
}

export interface RoleSummary {
  id: string
  name: string
}

export const SUPPORTED_PROVIDERS = [
  { id: "anthropic", label: "Anthropic (Claude)" },
  { id: "openai", label: "OpenAI" },
  { id: "google", label: "Google AI (Gemini)" },
  { id: "google-vertex", label: "Google Vertex AI" },
  { id: "amazon-bedrock", label: "AWS Bedrock" },
  { id: "azure", label: "Azure AI Foundry / Azure OpenAI" },
  { id: "ollama", label: "Ollama (self-hosted)" },
  { id: "mistral", label: "Mistral" },
  { id: "cohere", label: "Cohere" },
  { id: "xai", label: "xAI (Grok)" },
  { id: "groq", label: "Groq" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "perplexity", label: "Perplexity" },
  { id: "togetherai", label: "Together AI" },
  { id: "deepinfra", label: "DeepInfra" },
  { id: "fireworks-ai", label: "Fireworks AI" },
  { id: "cerebras", label: "Cerebras" },
  { id: "vercel", label: "Vercel AI Gateway" },
] as const

export const PROVIDER_ACCENTS: Record<string, string> = {
  anthropic: "#CC785C",
  openai: "#10A37F",
  google: "#4285F4",
  "google-vertex": "#1A73E8",
  "amazon-bedrock": "#FF9900",
  azure: "#2E90E0",
  mistral: "#FA520F",
  cohere: "#FF7759",
  xai: "#6B7280",
  groq: "#F55036",
  deepseek: "#4D6BFE",
  openrouter: "#6467F2",
  perplexity: "#20808D",
  togetherai: "#3E63DD",
  deepinfra: "#14B8A6",
  "fireworks-ai": "#6720FF",
  cerebras: "#F15A29",
}

export function providerAccent(id: string): string {
  return PROVIDER_ACCENTS[id] ?? "var(--ellmgate-text-secondary)"
}

const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  SUPPORTED_PROVIDERS.map((provider) => [provider.id, provider.label]),
)

export function providerLabel(id: string): string {
  return PROVIDER_LABELS[id] ?? id
}

const PROVIDER_ICON_IDS = new Set<string>([
  "openai",
  "anthropic",
  "google",
  "google-vertex",
  "amazon-bedrock",
  "azure",
  "mistral",
  "cohere",
  "xai",
  "groq",
  "deepseek",
  "openrouter",
  "perplexity",
  "togetherai",
  "deepinfra",
  "fireworks-ai",
  "cerebras",
  "ollama",
  "vercel",
])

export function providerInitial(id: string): string {
  return providerLabel(id).trim().charAt(0).toUpperCase() || "?"
}

export function providerIconUrl(id: string): string | null {
  return PROVIDER_ICON_IDS.has(id) ? `/assets/providers/${id}.svg` : null
}

export interface CatalogModel {
  id: string
  name: string
  family: string | null
  releaseDate: string | null
  knowledge: string | null
  contextLimit: number | null
  outputLimit: number | null
  reasoning: boolean
  toolCall: boolean
  openWeights: boolean
  inputModalities: string[]
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number } | null
}
export interface CatalogProvider {
  id: string
  name: string
  modelCount: number
  models: CatalogModel[]
}

export type SupportedProvider = (typeof SUPPORTED_PROVIDERS)[number]

export type ModelProviderCount = {
  id: string
  label: string
  count: number
  accent: string
  iconUrl: string | null
  percent: number
}

export function buildModelsByProvider(models: readonly { providerId: string }[]): ModelProviderCount[] {
  const counts = new Map<string, number>()
  for (const model of models) {
    const id = model.providerId
    if (!id) continue
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }

  const entries = Array.from(counts, ([id, count]) => ({
    id,
    label: providerLabel(id),
    count,
    accent: providerAccent(id),
    iconUrl: providerIconUrl(id),
  }))

  entries.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

  const maxCount = entries.reduce((max, entry) => Math.max(max, entry.count), 0)

  return entries.map((entry) => ({
    ...entry,
    percent: maxCount > 0 ? (entry.count / maxCount) * 100 : 0,
  }))
}

export const DEFAULT_FORM: ModelForm = {
  modelType: "llm",
  providerId: "",
  providerIsCustom: false,
  modelId: "",
  enabled: true,
  isSmallModel: false,
  reasoning: "auto",
  inputModalitiesOverride: false,
  inputModalities: ["text"],
  apiKey: "",
  hasExistingKey: false,
  replacingKey: false,
  baseURL: "",
  ollamaTransport: "openai-compatible",
  ollamaContextTokens: "",
  ollamaCaPem: "",
  ollamaCaConfigured: false,
  usePrivateOllamaCa: false,
  apiVersion: "",
  selectedRoleIds: [],
  pricingOverride: false,
  pricingInput: "",
  pricingOutput: "",
  pricingCacheRead: "",
  pricingCacheWrite: "",
  authType: "api_key",
  showModelOptions: false,
  maxOutputTokens: "",
  temperatureMin: "",
  temperatureMax: "",
  temperatureDefault: "",
  topP: "",
  topK: "",
  stopSequences: "",
  frequencyPenalty: "",
  presencePenalty: "",
  seed: "",
  responseFormatPolicy: "",
  serviceTier: "",
  anthropicInferenceGeo: "",
  bedrockGeoPrefix: "",
  openaiRegion: "",
  bedrockRegion: "",
  mistralSafePrompt: "",
  cohereSafetyMode: "",
  googleSafety_harassment: "",
  googleSafety_hate: "",
  googleSafety_sexual: "",
  googleSafety_dangerous: "",
  googleSafety_civic: "",
}

export const GOOGLE_SAFETY_CATEGORIES = [
  { key: "googleSafety_harassment" as const, category: "HARM_CATEGORY_HARASSMENT", label: "Harassment" },
  { key: "googleSafety_hate" as const, category: "HARM_CATEGORY_HATE_SPEECH", label: "Hate Speech" },
  { key: "googleSafety_sexual" as const, category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", label: "Sexually Explicit" },
  { key: "googleSafety_dangerous" as const, category: "HARM_CATEGORY_DANGEROUS_CONTENT", label: "Dangerous Content" },
  { key: "googleSafety_civic" as const, category: "HARM_CATEGORY_CIVIC_INTEGRITY", label: "Civic Integrity" },
] as const

export const GOOGLE_SAFETY_THRESHOLDS = [
  { value: "", label: "Default" },
  { value: "BLOCK_LOW_AND_ABOVE", label: "Block Low+" },
  { value: "BLOCK_MEDIUM_AND_ABOVE", label: "Block Medium+" },
  { value: "BLOCK_ONLY_HIGH", label: "Block High Only" },
  { value: "BLOCK_NONE", label: "Block None" },
  { value: "OFF", label: "Off" },
]

export type GoogleSafetyFields = Pick<
  ModelForm,
  | "googleSafety_harassment"
  | "googleSafety_hate"
  | "googleSafety_sexual"
  | "googleSafety_dangerous"
  | "googleSafety_civic"
>

export function deserializeGoogleSafety(settings: unknown): GoogleSafetyFields {
  const result: GoogleSafetyFields = {
    googleSafety_harassment: "",
    googleSafety_hate: "",
    googleSafety_sexual: "",
    googleSafety_dangerous: "",
    googleSafety_civic: "",
  }
  if (!Array.isArray(settings)) return result
  for (const setting of settings as Array<{ category: string; threshold: string }>) {
    const match = GOOGLE_SAFETY_CATEGORIES.find((c) => c.category === setting.category)
    if (match) result[match.key] = setting.threshold
  }
  return result
}

export function serializeGoogleSafety(f: ModelForm): Array<{ category: string; threshold: string }> | undefined {
  const settings: Array<{ category: string; threshold: string }> = []
  for (const { key, category } of GOOGLE_SAFETY_CATEGORIES) {
    const threshold = f[key]
    if (threshold) settings.push({ category, threshold })
  }
  return settings.length > 0 ? settings : undefined
}

export const OPENAI_REGIONS = [
  { value: "", label: "Default", url: "" },
  { value: "us", label: "United States", url: "https://us.api.openai.com/v1" },
  { value: "eu", label: "Europe (EEA + Switzerland)", url: "https://eu.api.openai.com/v1" },
  { value: "au", label: "Australia", url: "https://au.api.openai.com/v1" },
  { value: "ca", label: "Canada", url: "https://ca.api.openai.com/v1" },
  { value: "jp", label: "Japan", url: "https://jp.api.openai.com/v1" },
  { value: "in", label: "India", url: "https://in.api.openai.com/v1" },
  { value: "sg", label: "Singapore", url: "https://sg.api.openai.com/v1" },
  { value: "kr", label: "South Korea", url: "https://kr.api.openai.com/v1" },
  { value: "gb", label: "United Kingdom", url: "https://gb.api.openai.com/v1" },
  { value: "ae", label: "United Arab Emirates", url: "https://ae.api.openai.com/v1" },
]

export const BEDROCK_GEO_PREFIXES = [
  { value: "", label: "Default (no prefix)" },
  { value: "global", label: "Global (all regions)" },
  { value: "us", label: "United States" },
  { value: "us-gov", label: "US Government" },
  { value: "eu", label: "European Union" },
  { value: "apac", label: "Asia Pacific" },
  { value: "au", label: "Australia" },
  { value: "ca", label: "Canada" },
  { value: "jp", label: "Japan" },
]

export function detectOpenaiRegion(baseURL: string): string {
  if (!baseURL) return ""
  const match = baseURL.match(/https?:\/\/(\w+)\.api\.openai\.com/)
  return match?.[1] ?? ""
}

type PricingFields = Pick<
  ModelForm,
  "pricingOverride" | "pricingInput" | "pricingOutput" | "pricingCacheRead" | "pricingCacheWrite"
>

export type PricingOverrideResult = { ok: true; pricing: PricingOverride | null } | { ok: false; error: string }

function parseRate(value: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const rate = Number(trimmed)
  return Number.isFinite(rate) && rate >= 0 ? rate : Number.NaN
}

export function buildPricingOverride(fields: PricingFields): PricingOverrideResult {
  if (!fields.pricingOverride) return { ok: true, pricing: null }
  const input = parseRate(fields.pricingInput)
  const output = parseRate(fields.pricingOutput)
  const cacheRead = parseRate(fields.pricingCacheRead)
  const cacheWrite = parseRate(fields.pricingCacheWrite)
  if ([input, output, cacheRead, cacheWrite].some((rate) => Number.isNaN(rate))) {
    return { ok: false, error: "Rates must be zero or a positive number." }
  }
  if (input === undefined || output === undefined) {
    return { ok: false, error: "Enter input and output rates, or untick Override catalogue pricing." }
  }
  return {
    ok: true,
    pricing: {
      inputPerMillion: input,
      outputPerMillion: output,
      ...(cacheRead === undefined ? {} : { cacheReadPerMillion: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWritePerMillion: cacheWrite }),
    },
  }
}

const rateText = (rate: number | undefined): string => (rate === undefined ? "" : String(rate))

export function overrideFieldsFrom(
  rates: PricingOverride | null,
): Pick<ModelForm, "pricingInput" | "pricingOutput" | "pricingCacheRead" | "pricingCacheWrite"> {
  return {
    pricingInput: rateText(rates?.inputPerMillion),
    pricingOutput: rateText(rates?.outputPerMillion),
    pricingCacheRead: rateText(rates?.cacheReadPerMillion),
    pricingCacheWrite: rateText(rates?.cacheWritePerMillion),
  }
}

export type PricingSummary = { text: string; label: "catalogue" | "override" | "unpriced" }

export function pricingSummary(effective: EffectivePricing | undefined): PricingSummary {
  if (!effective?.rates || effective.source === "none") return { text: "—", label: "unpriced" }
  const text = `$${effective.rates.inputPerMillion} / $${effective.rates.outputPerMillion}`
  return { text, label: effective.source === "admin_override" ? "override" : "catalogue" }
}

export const CATALOGUE_PRICING_SOURCE_LABEL: Record<CataloguePricingSource, string> = {
  models_dev: "models.dev catalogue",
  known_embedding: "built-in embedding rates",
}

export type CataloguePricingState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "priced"; source: CataloguePricingSource; rates: ModelPricingRates }
  | { status: "unpriced" }
  | { status: "not_loaded" }
  | { status: "error" }

const RateSchema = z.number().finite().min(0)

const CataloguePricingBody = z.object({
  data: z.object({
    source: z.enum(["models_dev", "known_embedding"]),
    rates: z.object({
      inputPerMillion: RateSchema,
      outputPerMillion: RateSchema,
      cacheReadPerMillion: RateSchema,
      cacheWritePerMillion: RateSchema,
    }),
  }),
})

const ErrorCodeBody = z.object({ error: z.object({ code: z.string() }) })

export function cataloguePricingStateFrom(status: number, body: unknown): CataloguePricingState {
  if (status === 200) {
    const parsed = CataloguePricingBody.safeParse(body)
    return parsed.success
      ? { status: "priced", source: parsed.data.data.source, rates: parsed.data.data.rates }
      : { status: "error" }
  }
  const code = ErrorCodeBody.safeParse(body)
  const errorCode = code.success ? code.data.error.code : null
  if (status === 404 && errorCode === "not_found") return { status: "unpriced" }
  if (status === 503 && errorCode === "model_catalog_not_loaded") return { status: "not_loaded" }
  return { status: "error" }
}
