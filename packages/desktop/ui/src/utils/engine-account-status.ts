import { z } from "zod"

export const LICENSE_STATUS_EVENT = "ellmgate:license-status"
export const HEARTBEAT_UNAUTHORIZED_EVENT = "ellmgate:heartbeat-unauthorized"
const ENGINE_HEARTBEAT_UNAUTHORIZED = "console.heartbeat.refused"

export function isEngineHeartbeatUnauthorized(type: string): boolean {
  return type === ENGINE_HEARTBEAT_UNAUTHORIZED
}

export const BlockedReason = z.enum([
  "account_suspended",
  "registration_revoked",
  "license_not_activated",
  "quota_exceeded",
])
export type BlockedReason = z.infer<typeof BlockedReason>

const BLOCKED_REASON_TEXT: Readonly<Record<BlockedReason, string>> = {
  account_suspended: "Your account has been suspended by your organisation.",
  registration_revoked: "This device's registration was revoked. Ask your administrator to enrol it again.",
  license_not_activated: "This Ellmgate deployment has no active licence. Contact your administrator.",
  quota_exceeded: "Usage limit reached. Contact your administrator to continue.",
}

const OptionalInstant = z.iso
  .datetime()
  .nullish()
  .transform((value) => value ?? null)

const StatusProperties = z.object({
  blocked: z.boolean().default(false),
  reason: BlockedReason.nullish(),
  blockedUntil: OptionalInstant,
  license: z.record(z.string(), z.unknown()).nullish(),
})

export const LicenseStatusDetail = z.object({
  blocked: z.boolean(),
  reason: z.string().nullable(),
  until: z.string().nullable(),
  license: z.record(z.string(), z.unknown()).nullable().optional(),
})
export type LicenseStatusDetail = z.infer<typeof LicenseStatusDetail>

export function licenseStatusFromEngineEvent(type: string, properties: unknown): LicenseStatusDetail | null {
  if (type === "usage.status.changed") {
    const parsed = StatusProperties.safeParse(properties ?? {})
    if (!parsed.success) return null
    return {
      blocked: parsed.data.blocked,
      reason: parsed.data.reason ? BLOCKED_REASON_TEXT[parsed.data.reason] : null,
      until: parsed.data.blockedUntil,
      license: parsed.data.license ?? null,
    }
  }
  return null
}

export const BLOCKED_FALLBACK_MESSAGE = "Usage is blocked. Contact your administrator to continue."

export function blockedOverlayMessage(reason: string | null): string {
  return reason && reason.trim().length > 0 ? reason : BLOCKED_FALLBACK_MESSAGE
}

export function blockedResetLabel(
  until: string | null,
  format: Intl.DateTimeFormatOptions & { locale?: string } = {},
): string | null {
  if (!until) return null
  const instant = new Date(until)
  if (Number.isNaN(instant.getTime())) return null
  const { locale, ...options } = format
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", ...options })
  return `Resets ${formatter.format(instant)}.`
}
