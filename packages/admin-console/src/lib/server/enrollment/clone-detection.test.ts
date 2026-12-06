import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

const ACTIVATION = "a0000000-0000-4000-8000-000000000001"

type SetCall = readonly unknown[]
let client: { set: (...args: unknown[]) => Promise<string | null> } | null
let setResult: string | null | Error
const setCalls: SetCall[] = []

mock.module("#lib/server/redis.ts", () => ({
  getCommandClient: async () => client,
}))
mock.module("#db", () => ({ db: () => ({}), withTenantDbTransaction: async () => [] }))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const detection = await import("./clone-detection")

beforeEach(() => {
  setCalls.length = 0
  setResult = "OK"
  client = {
    set: async (...args: unknown[]) => {
      setCalls.push(args)
      if (setResult instanceof Error) throw setResult
      return setResult
    },
  }
})

afterAll(() => mock.restore())

describe("redisCloneDedupe", () => {
  it("claims the activation for 24 hours with a single SET NX", async () => {
    expect(await detection.redisCloneDedupe(ACTIVATION)).toBe("first")
    expect(setCalls).toEqual([[`enrollment:clone-suspected:${ACTIVATION}`, "1", "EX", 86_400, "NX"]])
  })

  it("reports a duplicate when the activation was already flagged in the window", async () => {
    setResult = null
    expect(await detection.redisCloneDedupe(ACTIVATION)).toBe("duplicate")
  })

  it("reports Redis as unavailable instead of skipping the flag", async () => {
    client = null
    expect(await detection.redisCloneDedupe(ACTIVATION)).toBe("unavailable")
    client = {
      set: async () => {
        throw new Error("connection reset")
      },
    }
    expect(await detection.redisCloneDedupe(ACTIVATION)).toBe("unavailable")
  })
})

describe("clone audit details", () => {
  it("record ids and the hostname count, never hostnames", () => {
    const details = detection.cloneAuditDetails({
      tenantId: "t",
      activationId: ACTIVATION,
      makThumbprint: null,
      hostnameCount: 3,
      registrationIds: Array.from({ length: 30 }, (_, index) => `r${index}`),
    })
    expect(details).toEqual({
      activationId: ACTIVATION,
      makThumbprint: null,
      hostnameCount: 3,
      windowHours: 24,
      registrationIds: Array.from({ length: 20 }, (_, index) => `r${index}`),
    })
    expect(Object.keys(details)).not.toContain("hostnames")
  })
})
