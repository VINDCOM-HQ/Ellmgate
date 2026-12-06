import { z } from "zod"
import type { CanarySettings } from "@vindcom/platform-core/schemas/canary-settings"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const CANARY_NO_STORE = { "Cache-Control": "no-store" } as const

export const CreateDecoyCanary = z.strictObject({
  label: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(
      /^[^\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+$/,
      "Label must not contain control or invisible characters",
    ),
})

export const CanaryTokenId = z.string().uuid()

export function canaryTokenId(raw: string | undefined): string {
  const parsed = CanaryTokenId.safeParse(raw)
  if (!parsed.success) throw validationError("id", "Must be a canary token id")
  return parsed.data
}

export function canarySettingsAuditView(settings: CanarySettings.Info) {
  return {
    rotationDays: settings.rotationDays,
    watchDays: settings.watchDays,
    webhookEnabled: settings.webhook.enabled,
    webhookHost: settings.webhook.url === null ? null : new URL(settings.webhook.url).host,
    emailEnabled: settings.email.enabled,
    emailRecipientCount: settings.email.recipientUserIds.length,
  }
}
