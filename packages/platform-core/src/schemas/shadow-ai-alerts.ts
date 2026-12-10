import z from "zod"
import { CanarySettings } from "./canary-settings"

export namespace ShadowAiAlerts {
  export const EMAIL_REPEAT_HOURS = 24
  export const EMAIL_PERSON_GAP_MINUTES = 60
  export const MAX_LISTED_COMPONENTS = 20

  export const Email = CanarySettings.Email
  export type Email = z.infer<typeof Email>

  export const Settings = z.strictObject({ email: CanarySettings.EmailView })
  export type Settings = z.infer<typeof Settings>

  export const DEFAULTS: Settings = { email: { enabled: false, recipientUserIds: [] } }

  export const Update = z.strictObject({
    email: z.strictObject({
      enabled: z.boolean().optional(),
      recipientUserIds: CanarySettings.RecipientUserIds.optional(),
    }),
  })
  export type Update = z.infer<typeof Update>

  export type Problem = "email_recipients_required"

  export const PROBLEM_MESSAGES: Readonly<Record<Problem, string>> = {
    email_recipients_required: "Choose at least one administrator before switching email alerts on.",
  }

  export function merge(current: Settings, update: Update): Settings {
    return {
      email: {
        enabled: update.email.enabled ?? current.email.enabled,
        recipientUserIds: update.email.recipientUserIds ?? current.email.recipientUserIds,
      },
    }
  }

  export function problemOf(settings: Settings): Problem | null {
    return settings.email.enabled && settings.email.recipientUserIds.length === 0 ? "email_recipients_required" : null
  }

  export function view(settings: Settings, canSeeRecipients: boolean): Settings {
    const { recipientUserIds } = settings.email
    return {
      email: {
        enabled: settings.email.enabled,
        recipientUserIds: canSeeRecipients ? recipientUserIds : [],
        recipientCount: recipientUserIds.length,
      },
    }
  }
}
