import { describe, expect, it, mock } from "bun:test"

const noDatabase = () => {
  throw new Error("no database in this test")
}

mock.module("#db", () => ({ db: noDatabase, withTenantDbTransaction: noDatabase }))

const { assertPurposeAllowed, PURPOSE_NOT_ALLOWED_CODE } = await import("./policy")
const { ApiError } = await import("#lib/server/api-utils.ts")
const { SessionExport } = await import("@vindcom/platform-core/schemas/session-export")

const policy = SessionExport.Policy.parse({ ...SessionExport.DEFAULT_POLICY, enabled: true, allowedPurposes: ["support"] })

function refusalOf(run: () => void): InstanceType<typeof ApiError> | null {
  try {
    run()
    return null
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
}

describe("a session export or share purpose the policy does not allow", () => {
  it("is refused with 403 and the purpose code on the gateway share and engine upload paths alike, not a 400 validation error", () => {
    const refusal = refusalOf(() => assertPurposeAllowed(policy, "colleague"))
    expect(refusal?.status).toBe(403)
    expect(refusal?.code).toBe(PURPOSE_NOT_ALLOWED_CODE)
    expect(refusal?.message).toBe("This purpose is not allowed by policy")
  })

  it("lets an allowed purpose through", () => {
    expect(refusalOf(() => assertPurposeAllowed(policy, "support"))).toBeNull()
  })

})
