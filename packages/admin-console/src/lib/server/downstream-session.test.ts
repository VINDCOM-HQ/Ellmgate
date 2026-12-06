import { describe, expect, it } from "bun:test"
import {
  DOWNSTREAM_ID_TOKEN_TTL_SECONDS,
  DOWNSTREAM_REFRESH_GRACE_SECONDS,
  DOWNSTREAM_REFRESH_TTL_CEILING_SECONDS,
  resolveDownstreamTokenLifetimes,
} from "./downstream-session"

const NOW = 1_800_000_000

describe("resolveDownstreamTokenLifetimes", () => {
  it("uses the ceiling lifetimes when both timeouts are disabled", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 0, absoluteTimeoutHours: 0 },
      authTimeEpochSeconds: NOW - 999_999,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: DOWNSTREAM_ID_TOKEN_TTL_SECONDS,
      refreshTtlSeconds: DOWNSTREAM_REFRESH_TTL_CEILING_SECONDS,
    })
  })

  it("caps the id token to the idle window and grants refresh grace", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 30, absoluteTimeoutHours: 0 },
      authTimeEpochSeconds: NOW,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: 1800,
      refreshTtlSeconds: 1800 + DOWNSTREAM_REFRESH_GRACE_SECONDS,
    })
  })

  it("keeps the refresh token alive slightly beyond a long id token when idle exceeds it", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 45, absoluteTimeoutHours: 0 },
      authTimeEpochSeconds: NOW,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: 2700,
      refreshTtlSeconds: 3000,
    })
  })

  it("caps both lifetimes to the remaining absolute window", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 60, absoluteTimeoutHours: 8 },
      authTimeEpochSeconds: NOW - 8 * 3600 + 600,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: 600,
      refreshTtlSeconds: 600,
    })
  })

  it("rejects a session past its absolute timeout", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 60, absoluteTimeoutHours: 8 },
      authTimeEpochSeconds: NOW - 8 * 3600,
      nowEpochSeconds: NOW,
    })
    expect(result).toBeNull()
  })

  it("keeps the default one hour id token when idle is longer", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 240, absoluteTimeoutHours: 24 },
      authTimeEpochSeconds: NOW,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: DOWNSTREAM_ID_TOKEN_TTL_SECONDS,
      refreshTtlSeconds: 240 * 60,
    })
  })

  it("enforces a one minute floor on tiny remaining windows", () => {
    const result = resolveDownstreamTokenLifetimes({
      timeouts: { idleTimeoutMinutes: 60, absoluteTimeoutHours: 8 },
      authTimeEpochSeconds: NOW - 8 * 3600 + 10,
      nowEpochSeconds: NOW,
    })
    expect(result).toEqual({
      idTokenTtlSeconds: 60,
      refreshTtlSeconds: 60,
    })
  })
})
