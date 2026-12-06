import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

let blocking: { name: string; kind: "tokens" | "cost"; blockedUntil: string | null; message: string } | null = null

mock.module("#lib/server/token-limit-evaluator.ts", () => ({
  evaluateTokenLimits: async () => ({ usageLimits: [], blocked: blocking !== null, blocking, remainingTokens: null }),
}))

const { enforceUsageLimits } = await import("./chat-enterprise")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const USER = "b1000000-0000-4000-8000-000000000001"

async function refusal(): Promise<ApiError> {
  try {
    await enforceUsageLimits(TENANT, USER, [])
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error("the turn was not refused")
}

beforeEach(() => {
  blocking = null
})

describe("enforceUsageLimits on an assistant turn", () => {
  it("lets a turn through when no limit blocks", async () => {
    await enforceUsageLimits(TENANT, USER, [])
  })

  it("refuses with 429 quota_exceeded, fixed text, the limit in details and Retry-After", async () => {
    const blockedUntil = new Date(Date.now() + 90_000).toISOString()
    blocking = { name: "Monthly cap", kind: "tokens", blockedUntil, message: 'Token limit "Monthly cap" reached.' }
    const error = await refusal()
    expect(error.status).toBe(429)
    expect(error.code).toBe("quota_exceeded")
    expect(error.message).toBe("Usage limit reached")
    expect(error.details).toEqual({ limit: { name: "Monthly cap", kind: "tokens", blockedUntil } })
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(89)
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(90)
  })

  it("omits Retry-After when the limit has no reset time", async () => {
    blocking = { name: "Spend", kind: "cost", blockedUntil: null, message: "x" }
    const error = await refusal()
    expect(error.details).toEqual({ limit: { name: "Spend", kind: "cost", blockedUntil: null } })
    expect(error.retryAfterSeconds).toBeUndefined()
  })
})
