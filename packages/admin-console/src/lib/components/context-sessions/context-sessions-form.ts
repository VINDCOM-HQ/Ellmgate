import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import type { SettingRowCopy } from "#lib/components/settings/setting-row.ts"

export type AppliesTo = "All apps" | "Desktop, terminal, VS Code" | "Web app"

export type SettingKey =
  | "autoCompaction"
  | "compactionThresholdPercent"
  | "outputPruning"
  | "compactionModel"
  | "localSessionRetentionDays"
  | "gatewaySessionRetentionDays"

export type SettingCopy = SettingRowCopy & {
  readonly details: readonly string[]
  readonly appliesTo: AppliesTo
}

const THRESHOLD_RANGE = `Enter ${MemoryConfig.THRESHOLD_PERCENT_MIN} to ${MemoryConfig.THRESHOLD_PERCENT_MAX}.`
const RETENTION_RANGE = `Enter ${MemoryConfig.RETENTION_DAYS_MIN} to ${MemoryConfig.RETENTION_DAYS_MAX} days.`

export const SETTING_COPY: Record<SettingKey, SettingCopy> = {
  autoCompaction: {
    label: "Automatic compaction",
    help: "Summarises older messages when a conversation nears the model's context limit; in the web app the earlier messages are not kept.",
    details: [
      "The summary lets the conversation keep going in the desktop app, terminal, VS Code, web app and console assistant. In the web app it replaces the earlier messages.",
      "If you turn this off, people can still compact a conversation themselves and see a clear message when it is too long for the model. On by default.",
    ],
    appliesTo: "All apps",
  },
  compactionThresholdPercent: {
    label: "Compaction threshold",
    help: "How full the context window can get, as a percentage, before automatic compaction starts.",
    details: [
      "Lower values compact sooner and keep requests smaller and cheaper; higher values keep more of the original conversation.",
      "Leave blank to use each app's built-in setting. The desktop app, terminal and VS Code compact when the provider's reported usage passes the usable window, or their own estimate passes 90%; the web app and console assistant compact at 85%.",
      THRESHOLD_RANGE,
    ],
    appliesTo: "All apps",
  },
  outputPruning: {
    label: "Output pruning",
    help: "Clears the full output of older tool runs, such as long command results, once a session builds up a lot of it.",
    details: ["The record that the tool ran is kept. Applies to the desktop app, terminal and VS Code. On by default."],
    appliesTo: "Desktop, terminal, VS Code",
  },
  compactionModel: {
    label: "Compaction model",
    help: "The model that writes compaction summaries, so conversation content is sent to this model's provider.",
    details: [
      "Choose a smaller, cheaper model to reduce cost. The list shows the enabled language models from Models.",
      "If someone cannot use the chosen model, their conversation's own model is used.",
    ],
    appliesTo: "All apps",
  },
  localSessionRetentionDays: {
    label: "Delete local conversations after",
    help: "Deletes conversations stored on people's computers once they have not been used for this many days.",
    details: [
      "Applies to the desktop app, terminal and VS Code. Clean-up runs when the app starts.",
      `Leave blank to keep conversations. ${RETENTION_RANGE}`,
    ],
    appliesTo: "Desktop, terminal, VS Code",
  },
  gatewaySessionRetentionDays: {
    label: "Delete web app conversations after",
    help: "Deletes web app conversations stored on the server, including their shared links, once they have not been used for this many days.",
    details: [
      "Turning this on or shortening it asks you to confirm before saving, because older conversations are then deleted for everyone within about an hour and cannot be recovered.",
      "Audit records follow their own retention.",
      `Leave blank to keep conversations. ${RETENTION_RANGE}`,
    ],
    appliesTo: "Web app",
  },
}

export type ContextSessionsForm = {
  readonly autoCompaction: boolean
  readonly outputPruning: boolean
  readonly thresholdInput: string
  readonly modelKey: string
  readonly localRetentionInput: string
  readonly gatewayRetentionInput: string
}

export type CatalogueModel = {
  readonly providerId: string
  readonly modelId: string
  readonly enabled: boolean
  readonly modelType?: string
}

export type ModelOption = { readonly key: string; readonly label: string }

export const OWN_MODEL_KEY = ""

const KEY_SEPARATOR = "\u001f"

export function modelKey(model: MemoryConfig.ModelRef | null): string {
  return model ? `${model.providerId}${KEY_SEPARATOR}${model.modelId}` : OWN_MODEL_KEY
}

export function modelFromKey(key: string): MemoryConfig.ModelRef | null {
  if (key === OWN_MODEL_KEY) return null
  const [providerId, modelId] = key.split(KEY_SEPARATOR)
  return providerId && modelId ? { providerId, modelId } : null
}

function optionalNumberText(value: number | null): string {
  return value === null ? "" : String(value)
}

export function formFromSettings(settings: MemoryConfig.Settings): ContextSessionsForm {
  return {
    autoCompaction: settings.autoCompaction,
    outputPruning: settings.outputPruning,
    thresholdInput: optionalNumberText(settings.compactionThresholdPercent),
    modelKey: modelKey(settings.compactionModel),
    localRetentionInput: optionalNumberText(settings.localSessionRetentionDays),
    gatewayRetentionInput: optionalNumberText(settings.gatewaySessionRetentionDays),
  }
}

export const INITIAL_FORM: ContextSessionsForm = formFromSettings(MemoryConfig.DEFAULTS)

type ParsedNumber =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly error: string }

function parseOptionalWholeNumber(input: string, min: number, max: number, error: string): ParsedNumber {
  const trimmed = input.trim()
  if (trimmed === "") return { ok: true, value: null }
  if (!/^\d+$/.test(trimmed)) return { ok: false, error }
  const value = Number(trimmed)
  return value >= min && value <= max ? { ok: true, value } : { ok: false, error }
}

export const THRESHOLD_ERROR = `Enter a whole number from ${MemoryConfig.THRESHOLD_PERCENT_MIN} to ${MemoryConfig.THRESHOLD_PERCENT_MAX}, or leave it blank.`
export const RETENTION_ERROR = `Enter a whole number of days from ${MemoryConfig.RETENTION_DAYS_MIN} to ${MemoryConfig.RETENTION_DAYS_MAX}, or leave it blank to keep conversations.`

export function parseThreshold(input: string): ParsedNumber {
  return parseOptionalWholeNumber(
    input,
    MemoryConfig.THRESHOLD_PERCENT_MIN,
    MemoryConfig.THRESHOLD_PERCENT_MAX,
    THRESHOLD_ERROR,
  )
}

export function parseRetention(input: string): ParsedNumber {
  return parseOptionalWholeNumber(
    input,
    MemoryConfig.RETENTION_DAYS_MIN,
    MemoryConfig.RETENTION_DAYS_MAX,
    RETENTION_ERROR,
  )
}

export type FormErrors = {
  readonly threshold: string | null
  readonly localRetention: string | null
  readonly gatewayRetention: string | null
}

function errorOf(result: ParsedNumber): string | null {
  return result.ok ? null : result.error
}

export function formErrors(form: ContextSessionsForm): FormErrors {
  return {
    threshold: errorOf(parseThreshold(form.thresholdInput)),
    localRetention: errorOf(parseRetention(form.localRetentionInput)),
    gatewayRetention: errorOf(parseRetention(form.gatewayRetentionInput)),
  }
}

export function isFormValid(form: ContextSessionsForm): boolean {
  const errors = formErrors(form)
  return errors.threshold === null && errors.localRetention === null && errors.gatewayRetention === null
}

function valueOf(result: ParsedNumber): number | null {
  return result.ok ? result.value : null
}

export function buildUpdate(form: ContextSessionsForm): MemoryConfig.Update {
  return {
    autoCompaction: form.autoCompaction,
    outputPruning: form.outputPruning,
    compactionThresholdPercent: valueOf(parseThreshold(form.thresholdInput)),
    compactionModel: modelFromKey(form.modelKey),
    localSessionRetentionDays: valueOf(parseRetention(form.localRetentionInput)),
    gatewaySessionRetentionDays: valueOf(parseRetention(form.gatewayRetentionInput)),
  }
}

export function modelOptions(
  catalogue: readonly CatalogueModel[],
  current: MemoryConfig.ModelRef | null,
): ModelOption[] {
  const enabled = catalogue
    .filter((model) => model.enabled && (model.modelType === undefined || model.modelType === "llm"))
    .map((model) => ({
      key: modelKey({ providerId: model.providerId, modelId: model.modelId }),
      label: `${model.providerId} / ${model.modelId}`,
    }))
    .sort((left, right) => left.label.localeCompare(right.label))
  const currentKey = modelKey(current)
  const missingCurrent =
    current && !enabled.some((option) => option.key === currentKey)
      ? [{ key: currentKey, label: `${current.providerId} / ${current.modelId} (no longer enabled)` }]
      : []
  return [{ key: OWN_MODEL_KEY, label: "The conversation's own model" }, ...enabled, ...missingCurrent]
}

export type MemoryUpdateRequest = MemoryConfig.Update & { readonly confirmGatewayRetention?: true }

export function requestedGatewayRetention(form: ContextSessionsForm): number | null {
  return valueOf(parseRetention(form.gatewayRetentionInput))
}

export function needsGatewayRetentionConfirmation(saved: number | null, form: ContextSessionsForm): boolean {
  return MemoryConfig.tightensGatewayRetention(saved, requestedGatewayRetention(form))
}

export function gatewayRetentionConfirmationMessage(days: number): string {
  const period = days === 1 ? "1 day" : `${days} days`
  return `Web app conversations that have not been used for ${period} will be deleted for everyone, including their shared links, within about an hour of saving. This cannot be undone.`
}

export function buildRequest(form: ContextSessionsForm, gatewayRetentionConfirmed: boolean): MemoryUpdateRequest {
  const update = buildUpdate(form)
  return gatewayRetentionConfirmed ? { ...update, confirmGatewayRetention: true } : update
}
