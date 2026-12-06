import { describe, expect, it, mock } from "bun:test"

let verdict: { allowed: true } | { allowed: false; retryAfterSeconds: number } = { allowed: true }
const attempts: { ip: string; username: string }[] = []

mock.module("#lib/server/rate-limiters.ts", () => ({
  appSignInAttempt: async (input: { ip: string; username: string }) => {
    attempts.push(input)
    return verdict
  },
}))
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: { verifyCurrentPassword: async () => true },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
}))

const { requireOwnerStepUp } = await import("./owner-step-up")
const { ApiError } = await import("#lib/server/api-utils.ts")

const AUTH = {
  tenantId: "d0000000-0000-4000-8000-000000000001",
  userId: "local:owner@example.com",
  email: "owner@example.com",
  roles: [],
  session: null,
}
const ACTOR = { isOwner: true, authSource: "local", userUuid: "d0000000-0000-4000-8000-0000000000c1" }
const WORDING = { session: "s", owner: "o", password: "p" }

describe("requireOwnerStepUp", () => {
  it("answers a spent limit with the time left in the window", async () => {
    verdict = { allowed: false, retryAfterSeconds: 241 }
    const refused = await requireOwnerStepUp(AUTH, ACTOR, "a password", "203.0.113.4", WORDING).catch(
      (error: unknown) => error,
    )
    expect(refused).toBeInstanceOf(ApiError)
    expect(refused).toMatchObject({ status: 429, code: "rate_limited", retryAfterSeconds: 241 })
    expect(attempts.at(-1)).toEqual({ ip: "203.0.113.4", username: "local:owner@example.com" })
  })

  it("spends no attempt when no password is offered", async () => {
    verdict = { allowed: false, retryAfterSeconds: 241 }
    const before = attempts.length
    await requireOwnerStepUp(AUTH, ACTOR, undefined, "203.0.113.4", WORDING).catch(() => undefined)
    expect(attempts.length).toBe(before)
  })
})
