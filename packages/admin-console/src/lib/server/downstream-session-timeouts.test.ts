import { beforeEach, describe, expect, it, mock } from "bun:test"

let rows: Array<{ idleTimeoutMinutes: number | null; absoluteTimeoutHours: number | null }> = []

mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }) }),
}))

const { getDownstreamSessionTimeouts } = await import("./downstream-session")

const TENANT_ID = "a1000000-0000-4000-8000-000000000001"

beforeEach(() => {
  rows = []
})

describe("getDownstreamSessionTimeouts", () => {
  it("reads the configured agent timeouts", async () => {
    rows = [{ idleTimeoutMinutes: 15, absoluteTimeoutHours: 8 }]
    expect(await getDownstreamSessionTimeouts(TENANT_ID)).toEqual({ idleTimeoutMinutes: 15, absoluteTimeoutHours: 8 })
  })

  it("never hands out a 0 agent session duration, so app tokens keep an absolute timeout", async () => {
    rows = [{ idleTimeoutMinutes: 0, absoluteTimeoutHours: 0 }]
    expect(await getDownstreamSessionTimeouts(TENANT_ID)).toEqual({ idleTimeoutMinutes: 60, absoluteTimeoutHours: 24 })
  })

  it("uses the defaults before a tenant exists", async () => {
    expect(await getDownstreamSessionTimeouts(TENANT_ID)).toEqual({ idleTimeoutMinutes: 60, absoluteTimeoutHours: 24 })
  })
})
