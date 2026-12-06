import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

let configuredPeriod: unknown = undefined

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({ DEK_CRYPTO_PERIOD_DAYS: configuredPeriod }),
}))

const { cryptoPeriodStatus, dataKeyCryptoPeriodDays, DEFAULT_DEK_CRYPTO_PERIOD_DAYS } = await import("./crypto-period")

const MS_PER_DAY = 1000 * 60 * 60 * 24
const NOW = 1_800_000_000_000

describe("cryptoPeriodStatus", () => {
  it("reports null age and not overdue when the key has never been set", () => {
    expect(cryptoPeriodStatus(null, 365, NOW)).toEqual({
      periodDays: 365,
      ageDays: null,
      overdue: false,
      dueInDays: null,
    })
  })

  it("flags a key past its period as overdue with a negative dueInDays", () => {
    const lastRotated = new Date(NOW - 400 * MS_PER_DAY).toISOString()
    expect(cryptoPeriodStatus(lastRotated, 365, NOW)).toEqual({
      periodDays: 365,
      ageDays: 400,
      overdue: true,
      dueInDays: -35,
    })
  })

  it("treats a key exactly at its period as overdue", () => {
    const lastRotated = new Date(NOW - 365 * MS_PER_DAY)
    const status = cryptoPeriodStatus(lastRotated, 365, NOW)
    expect(status.overdue).toBe(true)
    expect(status.dueInDays).toBe(0)
  })

  it("reports a not-yet-due key with days remaining", () => {
    const lastRotated = new Date(NOW - 10 * MS_PER_DAY)
    const status = cryptoPeriodStatus(lastRotated, 365, NOW)
    expect(status.overdue).toBe(false)
    expect(status.ageDays).toBe(10)
    expect(status.dueInDays).toBe(355)
  })

  it("treats an unparseable date as unknown, not overdue", () => {
    expect(cryptoPeriodStatus("not-a-date", 365, NOW)).toEqual({
      periodDays: 365,
      ageDays: null,
      overdue: false,
      dueInDays: null,
    })
  })
})

describe("dataKeyCryptoPeriodDays", () => {
  beforeEach(() => {
    configuredPeriod = undefined
  })

  it("uses the default when unset", () => {
    expect(dataKeyCryptoPeriodDays()).toBe(DEFAULT_DEK_CRYPTO_PERIOD_DAYS)
  })

  it("uses a positive configured override", () => {
    configuredPeriod = 90
    expect(dataKeyCryptoPeriodDays()).toBe(90)
  })

  it("falls back to the default for a non-positive value", () => {
    configuredPeriod = 0
    expect(dataKeyCryptoPeriodDays()).toBe(DEFAULT_DEK_CRYPTO_PERIOD_DAYS)
  })
})

afterAll(() => {
  mock.restore()
})
