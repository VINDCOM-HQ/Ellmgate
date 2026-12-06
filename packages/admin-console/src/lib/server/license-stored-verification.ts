import { License } from "@vindcom/platform-core/schemas/license"

export type StoredLicenseStartupSkipReason =
  | "missing_activation_server"
  | "missing_encrypted_key"
  | "missing_tenant_api_key"
  | "missing_signing_secret"

export const CLEARING_VERIFY_REASONS = [
  "revoked",
  "expired",
  "not_active_on_server",
  "no_active_activation",
  "tenant_mismatch",
  "unsupported_tier",
] as const satisfies ReadonlyArray<License.VerifyReason>

export const SUSPENDING_VERIFY_REASONS = [
  "invalid_signature",
  "unknown_key",
] as const satisfies ReadonlyArray<License.VerifyReason>

export type StoredLicenseStartupResult =
  | { outcome: "skipped"; reason: StoredLicenseStartupSkipReason }
  | { outcome: "cleared"; reason: ClearingVerifyReason }
  | { outcome: "suspended"; reason: License.VerifyReason | "verification_failed" }
  | { outcome: "verified" }

export type ClearingVerifyReason = (typeof CLEARING_VERIFY_REASONS)[number]

const CLEARING_REASONS: ReadonlySet<License.VerifyReason> = new Set(CLEARING_VERIFY_REASONS)

function isClearingReason(reason: License.VerifyReason): reason is ClearingVerifyReason {
  return CLEARING_REASONS.has(reason)
}

export function resolveStoredLicenseStartupResult(params: {
  verification: License.VerifyResponse
}): Extract<StoredLicenseStartupResult, { outcome: "cleared" | "suspended" | "verified" }> {
  if (params.verification.valid) {
    return { outcome: "verified" }
  }
  const reason = params.verification.reason
  if (reason === undefined) {
    return { outcome: "suspended", reason: "verification_failed" }
  }
  if (isClearingReason(reason)) {
    return { outcome: "cleared", reason }
  }
  return { outcome: "suspended", reason }
}
