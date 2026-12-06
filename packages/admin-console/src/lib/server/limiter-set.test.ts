import { afterAll, describe, expect, mock, test } from "bun:test"

mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => null }))

const { createLimiterSet, perMinute } = await import("./limiter-set")

afterAll(() => mock.restore())

const allow = createLimiterSet({
  prefix: "limiter-set-test",
  table: { act: { user: perMinute(1), global: perMinute(3) } },
  buckets: ["user", "global"] as const,
})

async function attempts(user: string, count: number): Promise<boolean[]> {
  return Array.fromAsync({ length: count }, () => allow("act", { user, global: true }))
}

describe("createLimiterSet", () => {
  test("a caller refused by its own bucket does not drain the shared global bucket", async () => {
    expect(await attempts("noisy", 10)).toEqual([true, ...Array.from({ length: 9 }, () => false)])
    expect(await attempts("second", 1)).toEqual([true])
    expect(await attempts("third", 1)).toEqual([true])
    expect(await attempts("fourth", 1)).toEqual([false])
  })
})
