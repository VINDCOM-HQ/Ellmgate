import { z } from "zod"

export namespace CanarySettings {
  export const ROTATION_DAYS = { min: 7, max: 365, fallback: 30 } as const
  export const WATCH_DAYS = { min: 30, max: 1825, fallback: 400 } as const
  export const WEBHOOK_URL_MAX = 2048
  export const EMAIL_RECIPIENTS_MAX = 20

  const Days = (bounds: { readonly min: number; readonly max: number }) =>
    z.number().int().min(bounds.min).max(bounds.max)

  export const RotationDays = Days(ROTATION_DAYS)
  export const WatchDays = Days(WATCH_DAYS)

  function parsedUrl(value: string): URL | null {
    try {
      return new URL(value)
    } catch {
      return null
    }
  }

  export const WebhookUrl = z
    .string()
    .trim()
    .max(WEBHOOK_URL_MAX)
    .url()
    .refine((value) => parsedUrl(value)?.protocol === "https:", { message: "The webhook URL must use https" })
    .refine((value) => {
      const url = parsedUrl(value)
      return url !== null && url.username === "" && url.password === ""
    }, "The webhook URL must not carry a user name or password")

  export const Timing = z.strictObject({
    rotationDays: RotationDays,
    watchDays: WatchDays,
  })
  export type Timing = z.infer<typeof Timing>

  export const DEFAULT_TIMING: Timing = { rotationDays: ROTATION_DAYS.fallback, watchDays: WATCH_DAYS.fallback }

  export const Webhook = z.strictObject({
    enabled: z.boolean(),
    url: WebhookUrl.nullable(),
    secretConfigured: z.boolean(),
    secretRotatedAt: z.string().datetime().nullable(),
  })
  export type Webhook = z.infer<typeof Webhook>

  export const RecipientUserIds = z
    .array(z.string().uuid())
    .max(EMAIL_RECIPIENTS_MAX)
    .refine((ids) => new Set(ids).size === ids.length, "Choose each recipient once")

  export const Email = z.strictObject({
    enabled: z.boolean(),
    recipientUserIds: RecipientUserIds,
  })
  export type Email = z.infer<typeof Email>

  export const DEFAULT_EMAIL: Email = { enabled: false, recipientUserIds: [] }

  export const EmailView = Email.extend({ recipientCount: z.number().int().min(0).optional() })
  export type EmailView = z.infer<typeof EmailView>

  export const Info = z
    .strictObject({
      rotationDays: RotationDays,
      watchDays: WatchDays,
      webhook: Webhook,
      email: EmailView,
    })
    .meta({ ref: "CanarySettings" })
  export type Info = z.infer<typeof Info>

  export const DEFAULTS: Info = {
    ...DEFAULT_TIMING,
    webhook: { enabled: false, url: null, secretConfigured: false, secretRotatedAt: null },
    email: DEFAULT_EMAIL,
  }

  export function view(settings: Info, canSeeRecipients: boolean): Info {
    const { recipientUserIds } = settings.email
    return {
      ...settings,
      email: {
        enabled: settings.email.enabled,
        recipientUserIds: canSeeRecipients ? recipientUserIds : [],
        recipientCount: recipientUserIds.length,
      },
    }
  }

  export const Update = z
    .strictObject({
      rotationDays: RotationDays.optional(),
      watchDays: WatchDays.optional(),
      webhook: z
        .strictObject({
          enabled: z.boolean().optional(),
          url: WebhookUrl.nullable().optional(),
        })
        .optional(),
      email: z
        .strictObject({
          enabled: z.boolean().optional(),
          recipientUserIds: RecipientUserIds.optional(),
        })
        .optional(),
    })
    .refine((value) => Object.keys(value).length > 0, { message: "Change at least one canary setting" })
    .meta({ ref: "CanarySettingsUpdate" })
  export type Update = z.infer<typeof Update>

  export type Problem =
    | "watch_shorter_than_rotation"
    | "webhook_url_required"
    | "webhook_secret_required"
    | "email_recipients_required"

  export const PROBLEM_MESSAGES: Readonly<Record<Problem, string>> = {
    watch_shorter_than_rotation: "The watch period must be at least as long as the rotation interval.",
    webhook_url_required: "Enter an https webhook URL before switching the webhook on.",
    webhook_secret_required: "Generate a signing secret before switching the webhook on.",
    email_recipients_required: "Choose at least one administrator before switching email alerts on.",
  }

  export function merge(current: Info, update: Update): Info {
    return {
      rotationDays: update.rotationDays ?? current.rotationDays,
      watchDays: update.watchDays ?? current.watchDays,
      webhook: {
        ...current.webhook,
        ...(update.webhook?.enabled === undefined ? {} : { enabled: update.webhook.enabled }),
        ...(update.webhook?.url === undefined ? {} : { url: update.webhook.url }),
      },
      email: {
        enabled: update.email?.enabled ?? current.email.enabled,
        recipientUserIds: update.email?.recipientUserIds ?? current.email.recipientUserIds,
      },
    }
  }

  export function problemOf(settings: Info): Problem | null {
    if (settings.watchDays < settings.rotationDays) return "watch_shorter_than_rotation"
    if (settings.webhook.enabled && settings.webhook.url === null) return "webhook_url_required"
    if (settings.webhook.enabled && !settings.webhook.secretConfigured) return "webhook_secret_required"
    if (settings.email.enabled && settings.email.recipientUserIds.length === 0) return "email_recipients_required"
    return null
  }

  export function timingOf(
    stored: { readonly rotationDays?: unknown; readonly watchDays?: unknown } | undefined,
  ): Timing {
    const parsed = Timing.safeParse({ rotationDays: stored?.rotationDays, watchDays: stored?.watchDays })
    if (!parsed.success || parsed.data.watchDays < parsed.data.rotationDays) return DEFAULT_TIMING
    return parsed.data
  }

  export function emailOf(
    stored: { readonly emailEnabled?: unknown; readonly emailRecipientUserIds?: unknown } | undefined,
  ): Email {
    const recipients = RecipientUserIds.safeParse(stored?.emailRecipientUserIds)
    if (!recipients.success || recipients.data.length === 0) return DEFAULT_EMAIL
    return { enabled: stored?.emailEnabled === true, recipientUserIds: recipients.data }
  }
}
