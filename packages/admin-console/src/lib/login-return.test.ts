import { describe, it, expect } from "bun:test"
import { LoginReturn } from "./login-return"

const ORIGIN = "https://console.example.com"

describe("LoginReturn.safePath", () => {
  it("keeps same-origin console pages with their query and fragment", () => {
    expect(LoginReturn.safePath("/settings", ORIGIN)).toBe("/settings")
    expect(LoginReturn.safePath("/users?page=2#top", ORIGIN)).toBe("/users?page=2#top")
  })

  it("never forwards a console sign-in to the app sign-in issuer or any API", () => {
    for (const issuerPath of [
      "/api/oidc/authorize-challenge",
      "/api/oidc/token",
      "/api/v1/users",
      "/internal/v1/gateway/trusted-issuers",
      "/auth/callback",
      "/login",
      "/login/app-account",
    ]) {
      expect(LoginReturn.safePath(issuerPath, ORIGIN), issuerPath).toBeNull()
    }
  })

  it("refuses other origins, protocol-relative and control-character paths", () => {
    for (const hostile of [
      "https://evil.example/",
      "//evil.example/x",
      "/\\evil.example",
      "/%0d%0aSet-Cookie:x",
      "javascript:alert(1)",
      "",
      null,
      undefined,
    ]) {
      expect(LoginReturn.safePath(hostile, ORIGIN), String(hostile)).toBeNull()
    }
  })
})

describe("LoginReturn.redirectFor", () => {
  it("sends a signed-in console user to a safe console page, or home", () => {
    expect(LoginReturn.redirectFor({ authenticated: true, returnUrl: "/settings", origin: ORIGIN })).toBe("/settings")
    expect(LoginReturn.redirectFor({ authenticated: true, returnUrl: "//evil", origin: ORIGIN })).toBe("/")
    expect(
      LoginReturn.redirectFor({
        authenticated: true,
        returnUrl: "/api/oidc/authorize-challenge?client_id=x",
        origin: ORIGIN,
      }),
    ).toBe("/")
  })

  it("keeps a signed-out visitor on the login form", () => {
    expect(LoginReturn.redirectFor({ authenticated: false, returnUrl: "/settings", origin: ORIGIN })).toBeNull()
  })
})
