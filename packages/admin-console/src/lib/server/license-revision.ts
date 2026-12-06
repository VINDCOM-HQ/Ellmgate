import { createHash } from "node:crypto"
import { License } from "@vindcom/platform-core/schemas/license"

export type StoredLicenceState = {
  readonly licenseKeyEnc: string | null
  readonly tenantApiKeyEnc: string | null
  readonly licenseTier: string | null
  readonly licenseStatus: string | null
  readonly licenseFeatures: unknown
  readonly licenseExpiresAt: Date | null
  readonly gracePeriodUntil: Date | null
}

type LicencePhase = "current" | "grace" | "ended"

function graceEndMs(state: StoredLicenceState, expiresAtMs: number | undefined): number | undefined {
  const stored = state.gracePeriodUntil?.getTime()
  if (stored !== undefined || expiresAtMs === undefined) return stored
  return expiresAtMs + License.GRACE_PERIOD_DAYS * License.MS_PER_DAY
}

function licencePhase(state: StoredLicenceState, nowMs: number): LicencePhase {
  const expiresAtMs = state.licenseExpiresAt?.getTime()
  if (expiresAtMs !== undefined && nowMs < expiresAtMs) return "current"
  const graceEnd = graceEndMs(state, expiresAtMs)
  if (graceEnd === undefined) return "current"
  return nowMs < graceEnd ? "grace" : "ended"
}

function sortedFeatures(features: unknown): unknown {
  if (typeof features !== "object" || features === null || Array.isArray(features)) return features ?? null
  return Object.entries(features).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

export function licenseRevision(state: StoredLicenceState, nowMs: number): string {
  const parts = [
    state.licenseKeyEnc,
    state.tenantApiKeyEnc,
    state.licenseTier,
    state.licenseStatus,
    sortedFeatures(state.licenseFeatures),
    state.licenseExpiresAt?.toISOString() ?? null,
    state.gracePeriodUntil?.toISOString() ?? null,
    licencePhase(state, nowMs),
  ]
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex")
}
