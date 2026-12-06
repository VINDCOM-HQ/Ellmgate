import { nowMs } from "@vindcom/admin-console-core/clock"

export const STALENESS_THRESHOLD_MS = 48 * 60 * 60 * 1000

export function isLicenseCheckStale(params: {
  lastLicenseCheckAt: Date | null
  licenseKeyEnc: string | null
  now?: Date
}): boolean {
  if (!params.licenseKeyEnc) {
    return true
  }

  const now = params.now?.getTime() ?? nowMs()
  const lastCheckMs = params.lastLicenseCheckAt?.getTime() ?? null

  if (lastCheckMs === null) {
    return true
  }

  return now - lastCheckMs > STALENESS_THRESHOLD_MS
}
