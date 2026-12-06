import { License } from "@vindcom/platform-core/schemas/license"
import { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"

export namespace LicenseChecker {
  type Tier = License.Tier
  type Status = License.Status

  type Features = {
    consoleAssistant?: boolean
    sessionObservability?: boolean
    ssoEntra?: boolean
    auditExport?: boolean
    prioritySupport?: boolean
    customModels?: boolean
  }

  interface LicenseState {
    tier: Tier
    licensed: boolean
    features: Features
    expiresAt: string | null
    status: Status
    warnings: string[]
    gracePeriodUntil: string | null
    enforced: boolean
    blocked: boolean
    blockedReason: LicenseBlockedReason.Code | null
  }

  function initialState(): LicenseState {
    return {
      tier: License.DEFAULT_TIER,
      licensed: false,
      features: {},
      expiresAt: null,
      status: "active",
      warnings: [],
      gracePeriodUntil: null,
      enforced: false,
      blocked: false,
      blockedReason: null,
    }
  }

  let state: LicenseState = initialState()

  export function updateFromHeartbeat(license: {
    tier: Tier
    licensed: boolean
    features?: Features
    expiresAt: string | null
    status: Status
    warnings: string[]
    gracePeriodUntil: string | null
    enforced: boolean
  }): void {
    state = {
      tier: license.tier,
      licensed: license.licensed,
      features: license.features ?? {},
      expiresAt: license.expiresAt,
      status: license.status,
      warnings: license.warnings,
      gracePeriodUntil: license.gracePeriodUntil,
      enforced: license.enforced,
      blocked: false,
      blockedReason: null,
    }
    evaluate()
  }

  function evaluate(): void {
    const licensed = state.licensed && (state.status === "active" || state.status === "grace_period")
    if (licensed) {
      state = {
        ...state,
        blocked: false,
        blockedReason: null,
      }
      return
    }

    state = {
      ...state,
      blocked: true,
      blockedReason: LicenseBlockedReason.forStatus(state.status),
    }
  }

  export function isBlocked(): boolean {
    return state.blocked
  }

  export function getBlockedReason(): LicenseBlockedReason.Code | null {
    return state.blockedReason
  }

  export function getTier(): Tier {
    return state.tier
  }

  export function getStatus(): Status {
    return state.status
  }

  export function getFeatures(): Features {
    return state.features
  }

  export function hasFeature(feature: keyof Features): boolean {
    return state.features[feature] === true
  }

  export function getWarnings(): string[] {
    return state.warnings
  }

  export function getWarningMessage(): string | null {
    if (state.status === "grace_period" && state.gracePeriodUntil) {
      const daysLeft = Math.ceil((new Date(state.gracePeriodUntil).getTime() - Date.now()) / 86400_000)
      return `License expired. Grace period: ${daysLeft} day${daysLeft === 1 ? "" : "s"} remaining.`
    }

    if (state.warnings.includes("license_expiring") && state.expiresAt) {
      const daysLeft = Math.ceil((new Date(state.expiresAt).getTime() - Date.now()) / 86400_000)
      return `License expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.`
    }

    return null
  }

  export function getGracePeriodUntil(): string | null {
    return state.gracePeriodUntil
  }

  export function reset(): void {
    state = initialState()
  }
}
