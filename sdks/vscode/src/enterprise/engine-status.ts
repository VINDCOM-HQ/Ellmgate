import type { z } from "zod"
import { zLicenseSummary, zUsageStatusChangedEvent } from "@ellmgate-ai/sdk/engine-zod"

export type EngineLicense = z.infer<typeof zLicenseSummary>

type BlockedReason = NonNullable<z.infer<typeof zUsageStatusChangedEvent>["reason"]>

const BLOCKED_REASON_TEXT: Readonly<Record<BlockedReason, string>> = {
  account_suspended: "Your account has been suspended by your organisation.",
  registration_revoked: "This device's registration was revoked. Ask your administrator to enrol it again.",
  license_not_activated: "This Ellmgate deployment has no active licence. Contact your administrator.",
  quota_exceeded: "Usage limit reached. Contact your administrator to continue.",
}

export type EngineStatusUpdate = {
  kind: "status"
  blocked: boolean
  reason: string | null
  until: string | null
  license: EngineLicense | null
}

export type UsageTransition = "blocked" | "unblocked"

export function engineStatusFromEvent(type: string, properties: unknown): EngineStatusUpdate | null {
  if (type === "usage.status.changed") {
    const parsed = zUsageStatusChangedEvent.safeParse(properties)
    if (!parsed.success) return null
    return {
      kind: "status",
      blocked: parsed.data.blocked,
      reason: parsed.data.reason ? BLOCKED_REASON_TEXT[parsed.data.reason] : null,
      until: parsed.data.blockedUntil,
      license: parsed.data.license,
    }
  }
  return null
}

export function usageTransition(previous: boolean | undefined, update: EngineStatusUpdate): UsageTransition | null {
  if (previous === undefined || previous === update.blocked) return null
  return update.blocked ? "blocked" : "unblocked"
}

const BLOCKED_FALLBACK = "Usage limit reached. Contact your administrator to continue."

export function formatResetUtc(until: string): string {
  const instant = new Date(until)
  if (Number.isNaN(instant.getTime())) return until
  return `${instant.toISOString().slice(0, 16).replace("T", " ")} UTC`
}

export function usageBlockedNotice(reason: string | null, until: string | null): string {
  const base = reason ?? BLOCKED_FALLBACK
  return until ? `Ellmgate: ${base} Resets ${formatResetUtc(until)}.` : `Ellmgate: ${base}`
}
