import { describe, expect, it } from "bun:test"
import { PasswordChangeGate } from "./password-change-gate"

describe("PasswordChangeGate.allowsApi", () => {
  it("lets a restricted caller reach only the change-password endpoint", () => {
    expect(PasswordChangeGate.allowsApi("/api/v1/me/password")).toBe(true)
  })

  it("refuses every other API route", () => {
    for (const path of [
      "/api/v1/models",
      "/api/v1/device/config",
      "/api/v1/me/password/extra",
      "/api/v1/me/passwordx",
      "/api/auth/change-password",
      "/api/v1/users",
    ]) {
      expect(PasswordChangeGate.allowsApi(path)).toBe(false)
    }
  })

  it("refuses when the route cannot be determined", () => {
    expect(PasswordChangeGate.allowsApi(null)).toBe(false)
  })
})

describe("PasswordChangeGate.pageRedirect", () => {
  it("sends every console page to the forced change page", () => {
    expect(PasswordChangeGate.pageRedirect("/")).toBe(PasswordChangeGate.PAGE_PATH)
    expect(PasswordChangeGate.pageRedirect("/users")).toBe(PasswordChangeGate.PAGE_PATH)
    expect(PasswordChangeGate.pageRedirect("/login/other")).toBe(PasswordChangeGate.PAGE_PATH)
  })

  it("leaves the forced change page and the sign-in page alone", () => {
    expect(PasswordChangeGate.pageRedirect(PasswordChangeGate.PAGE_PATH)).toBeNull()
    expect(PasswordChangeGate.pageRedirect("/login")).toBeNull()
  })

  it("leaves the static assets the change page needs alone", () => {
    expect(PasswordChangeGate.pageRedirect("/_app/immutable/entry/start.js")).toBeNull()
    expect(PasswordChangeGate.pageRedirect("/assets/branding/full-logo-light.svg")).toBeNull()
  })
})

describe("PasswordChangeGate.refusal", () => {
  it("is a 403 with the password_change_required code", () => {
    const refusal = PasswordChangeGate.refusal()
    expect(refusal.status).toBe(403)
    expect(refusal.code).toBe("password_change_required")
    expect(refusal.message).toBe(PasswordChangeGate.MESSAGE)
  })
})
