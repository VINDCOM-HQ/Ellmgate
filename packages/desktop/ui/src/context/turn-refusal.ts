import { z } from "zod"

export const MODEL_NOT_AVAILABLE_CODE = "model_not_available"
export const CONFIG_PENDING_CODE = "config_pending"
export const CONFIG_OFFLINE_EXPIRED_CODE = "config_offline_expired"
export const DEVICE_KEY_UNAVAILABLE_CODE = "device_key_unavailable"
export const POLICY_HOLD_CODE = "policy_hold"
export const ENGINE_UPDATE_REQUIRED_CODE = "engine_update_required"
export const MAX_REFUSAL_SUGGESTIONS = 10
const MAX_ID_LENGTH = 256

const ModelId = z.string().trim().min(1).max(MAX_ID_LENGTH)
const Suggestion = z.object({ providerId: ModelId, modelId: ModelId })
export type RefusalSuggestion = z.infer<typeof Suggestion>

const KnownDeviceKeyReason = z.enum(["helper_signature_rejected", "helper_not_found", "helper_untrusted"])
export type DeviceKeyReason = z.infer<typeof KnownDeviceKeyReason> | "unknown"

const DeviceKeyReasonField = z.unknown().transform((value): DeviceKeyReason => {
  const parsed = KnownDeviceKeyReason.safeParse(value)
  return parsed.success ? parsed.data : "unknown"
})

export type TurnRefusal =
  | { code: typeof MODEL_NOT_AVAILABLE_CODE; suggestions: RefusalSuggestion[] }
  | { code: typeof CONFIG_PENDING_CODE }
  | { code: typeof CONFIG_OFFLINE_EXPIRED_CODE }
  | { code: typeof DEVICE_KEY_UNAVAILABLE_CODE; reason: DeviceKeyReason }
  | { code: typeof POLICY_HOLD_CODE }
  | { code: typeof ENGINE_UPDATE_REQUIRED_CODE }

export type NoticeRefusal = Exclude<
  TurnRefusal,
  { code: typeof POLICY_HOLD_CODE } | { code: typeof ENGINE_UPDATE_REQUIRED_CODE }
>

const Suggestions = z
  .array(z.unknown())
  .catch([])
  .transform((items) =>
    items
      .slice(0, MAX_REFUSAL_SUGGESTIONS)
      .map((item) => Suggestion.safeParse(item))
      .flatMap((result) => (result.success ? [result.data] : [])),
  )

const Details = z
  .object({
    suggestions: Suggestions.optional(),
    reason: DeviceKeyReasonField.optional(),
  })
  .optional()
  .catch(undefined)

const Coded = z.object({ code: z.string(), details: Details })
type Coded = z.infer<typeof Coded>

const Envelope = z.object({ error: Coded })

function toRefusal(coded: Coded): TurnRefusal | null {
  if (coded.code === MODEL_NOT_AVAILABLE_CODE)
    return { code: coded.code, suggestions: coded.details?.suggestions ?? [] }
  if (coded.code === CONFIG_PENDING_CODE) return { code: coded.code }
  if (coded.code === CONFIG_OFFLINE_EXPIRED_CODE) return { code: coded.code }
  if (coded.code === POLICY_HOLD_CODE) return { code: coded.code }
  if (coded.code === ENGINE_UPDATE_REQUIRED_CODE) return { code: coded.code }
  if (coded.code === DEVICE_KEY_UNAVAILABLE_CODE)
    return { code: coded.code, reason: coded.details?.reason ?? "unknown" }
  return null
}

export function classifyTurnRefusal(error: unknown): TurnRefusal | null {
  if (error instanceof Error) return null
  const envelope = Envelope.safeParse(error)
  if (envelope.success) return toRefusal(envelope.data.error)
  const turnError = Coded.safeParse(error)
  return turnError.success ? toRefusal(turnError.data) : null
}
