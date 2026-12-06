import { env } from "#runtime-env"

export const DEFAULT_DEK_CRYPTO_PERIOD_DAYS = 365

const MS_PER_DAY = 1000 * 60 * 60 * 24

export function dataKeyCryptoPeriodDays(): number {
  const configured = env().DEK_CRYPTO_PERIOD_DAYS
  return typeof configured === "number" && configured > 0 ? configured : DEFAULT_DEK_CRYPTO_PERIOD_DAYS
}

export type CryptoPeriodStatus = {
  periodDays: number
  ageDays: number | null
  overdue: boolean
  dueInDays: number | null
}

export function cryptoPeriodStatus(
  lastRotated: Date | string | null,
  periodDays: number,
  now: number,
): CryptoPeriodStatus {
  if (lastRotated === null) {
    return { periodDays, ageDays: null, overdue: false, dueInDays: null }
  }
  const millis = lastRotated instanceof Date ? lastRotated.getTime() : new Date(lastRotated).getTime()
  if (Number.isNaN(millis)) {
    return { periodDays, ageDays: null, overdue: false, dueInDays: null }
  }
  const ageDays = Math.floor((now - millis) / MS_PER_DAY)
  return { periodDays, ageDays, overdue: ageDays >= periodDays, dueInDays: periodDays - ageDays }
}
