import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

let status = "active"

mock.module("#lib/server/license-enforcement.ts", () => ({
  getEffectiveLicense: async () => ({ tier: "enterprise", status, licensed: status === "active" }),
}))

const { enforceLicense } = await import("./chat-enterprise")

const TENANT = "a1000000-0000-4000-8000-000000000001"

async function refusal(): Promise<ApiError> {
  try {
    await enforceLicense(TENANT)
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error("the licence was not refused")
}

beforeEach(() => {
  status = "active"
})

describe("enforceLicense on an assistant turn", () => {
  it("lets an active licence through", async () => {
    await enforceLicense(TENANT)
  })

  it.each(["expired", "suspended", "revoked"])(
    "refuses a %s licence with 403 license_required and the state in details.licenseStatus",
    async (state) => {
      status = state
      const error = await refusal()
      expect(error.status).toBe(403)
      expect(error.code).toBe("license_required")
      expect(error.details).toEqual({ licenseStatus: state })
    },
  )

  it("keeps the message fixed text, so the state never travels in it", async () => {
    status = "suspended"
    const suspended = await refusal()
    status = "revoked"
    const revoked = await refusal()
    expect(suspended.message).toBe(revoked.message)
  })
})
