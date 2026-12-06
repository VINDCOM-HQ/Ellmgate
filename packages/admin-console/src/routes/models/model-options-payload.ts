import { basicModelOptions } from "#lib/model-option-editions.ts"
import { capabilityOptions, serializeGoogleSafety, type ModelForm } from "./models-form-utils"

type OptionEntry = readonly [string, unknown]

export function catalogueModelOptionFields(
  outputLimit: number | null,
  canUseAdvancedModelConfig: boolean,
): { showModelOptions: boolean; maxOutputTokens: string } {
  if (!canUseAdvancedModelConfig || outputLimit == null || outputLimit <= 0) {
    return { showModelOptions: false, maxOutputTokens: "" }
  }
  return { showModelOptions: true, maxOutputTokens: String(outputLimit) }
}

export function modelOptionsForLicense(
  modelOptions: Record<string, unknown>,
  canUseAdvancedModelConfig: boolean,
): Record<string, unknown> {
  return canUseAdvancedModelConfig ? modelOptions : basicModelOptions(modelOptions)
}

function numberEntry(key: string, raw: string, parse: (value: string) => number): OptionEntry[] {
  return raw ? [[key, parse(raw)]] : []
}

function textEntry(key: string, raw: string): OptionEntry[] {
  return raw ? [[key, raw]] : []
}

function stopSequencesEntry(raw: string): OptionEntry[] {
  if (!raw.trim()) return []
  return [
    [
      "stopSequences",
      raw
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    ],
  ]
}

function mistralSafePromptEntry(raw: ModelForm["mistralSafePrompt"]): OptionEntry[] {
  if (raw === "true") return [["mistralSafePrompt", true]]
  if (raw === "false") return [["mistralSafePrompt", false]]
  return []
}

function draftedModelOptions(form: ModelForm): Record<string, unknown> {
  const googleSafety = serializeGoogleSafety(form)
  const entries: OptionEntry[] = [
    ...Object.entries(capabilityOptions(form)),
    ...(form.isSmallModel ? [["isSmallModel", true] as const] : []),
    ...numberEntry("maxOutputTokens", form.maxOutputTokens, (value) => parseInt(value)),
    ...numberEntry("temperatureMin", form.temperatureMin, parseFloat),
    ...numberEntry("temperatureMax", form.temperatureMax, parseFloat),
    ...numberEntry("temperatureDefault", form.temperatureDefault, parseFloat),
    ...numberEntry("topP", form.topP, parseFloat),
    ...numberEntry("topK", form.topK, (value) => parseInt(value)),
    ...stopSequencesEntry(form.stopSequences),
    ...numberEntry("frequencyPenalty", form.frequencyPenalty, parseFloat),
    ...numberEntry("presencePenalty", form.presencePenalty, parseFloat),
    ...numberEntry("seed", form.seed, (value) => parseInt(value)),
    ...textEntry("responseFormatPolicy", form.responseFormatPolicy),
    ...textEntry("serviceTier", form.serviceTier),
    ...textEntry("anthropicInferenceGeo", form.anthropicInferenceGeo),
    ...textEntry("bedrockGeoPrefix", form.bedrockGeoPrefix),
    ...mistralSafePromptEntry(form.mistralSafePrompt),
    ...textEntry("cohereSafetyMode", form.cohereSafetyMode),
    ...(googleSafety ? [["googleSafetySettings", googleSafety] as const] : []),
  ]
  return Object.fromEntries(entries)
}

export function modelOptionsFromForm(form: ModelForm, canUseAdvancedModelConfig: boolean): Record<string, unknown> {
  return modelOptionsForLicense(draftedModelOptions(form), canUseAdvancedModelConfig)
}
