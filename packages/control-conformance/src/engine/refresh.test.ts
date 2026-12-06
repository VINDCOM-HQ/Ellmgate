import { describe, expect, it } from "bun:test"
import { configRoutesDownRefresh, refreshRefusal } from "./client"

describe("the provisioning refresh before an engine turn", () => {
  it("passes when the console accepts the engine", () => {
    expect(refreshRefusal({ status: 204, body: null })).toBeNull()
  })

  it("reports a signed-out engine as the turn's refusal instead of failing the case", () => {
    expect(
      refreshRefusal({ status: 401, body: { error: { code: "session_expired", message: "Session expired" } } }),
    ).toEqual({ status: 401, errorCode: "session_expired" })
    expect(refreshRefusal({ status: 403, body: { error: { code: "account_disabled" } } })).toEqual({
      status: 403,
      errorCode: "account_disabled",
    })
  })

  it("still fails the case on any other refusal", () => {
    expect(() => refreshRefusal({ status: 500, body: { error: { code: "internal_error" } } })).toThrow(
      "the engine refused the provisioning refresh (500)",
    )
  })
})

describe("the provisioning refresh after a sign-in while the console's config routes are down", () => {
  it("accepts only the engine's console_unavailable answer", () => {
    expect(
      configRoutesDownRefresh({ status: 503, body: { error: { code: "console_unavailable", status: 503 } } }),
    ).toBe(true)
    expect(configRoutesDownRefresh({ status: 503, body: { error: { code: "storage_unavailable" } } })).toBe(false)
    expect(configRoutesDownRefresh({ status: 502, body: { error: { code: "console_unavailable" } } })).toBe(false)
    expect(configRoutesDownRefresh({ status: 200, body: {} })).toBe(false)
  })
})
