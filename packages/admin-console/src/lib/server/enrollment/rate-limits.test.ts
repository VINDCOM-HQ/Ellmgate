import { afterAll, describe, expect, mock, test } from "bun:test"

mock.module("#lib/server/redis.ts", () => ({ getCommandClient: async () => null }))

const { allowEnrollmentRequest } = await import("./rate-limits")

afterAll(() => mock.restore())

async function exhaust(run: () => Promise<boolean>, attempts: number): Promise<number> {
  let allowed = 0
  for (let index = 0; index < attempts; index += 1) if (await run()) allowed += 1
  return allowed
}

describe("allowEnrollmentRequest", () => {
  test("user-key registration allows 10 per subject per hour", async () => {
    const subject = crypto.randomUUID()
    expect(await exhaust(() => allowEnrollmentRequest("user-key", { subject }), 12)).toBe(10)
  })

  test("user-key registration allows 60 per enrolment and 30 attested per enrolment per hour", async () => {
    const enrollment = crypto.randomUUID()
    expect(await exhaust(() => allowEnrollmentRequest("user-key", { enrollment }), 61)).toBe(60)
    const attested = crypto.randomUUID()
    expect(await exhaust(() => allowEnrollmentRequest("user-key", { attested }), 31)).toBe(30)
  })

  test("a bucket an action does not define is not consulted", async () => {
    const enrollment = crypto.randomUUID()
    expect(await exhaust(() => allowEnrollmentRequest("enroll", { enrollment }), 100)).toBe(100)
  })

  test("relinquish and attest are limited per subject", async () => {
    const subject = crypto.randomUUID()
    expect(await exhaust(() => allowEnrollmentRequest("relinquish", { subject }), 12)).toBe(10)
    expect(await exhaust(() => allowEnrollmentRequest("attest", { subject }), 12)).toBe(10)
  })
})
