import { describe, expect, it } from "bun:test"
import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"

describe("AuthMode.Signal", () => {
  it("parses a valid local-mode signal", () => {
    const parsed = AuthMode.Signal.parse({
      mode: "local",
      edition: "community",
      localLoginEnabled: true,
      issuer: "https://console.example.com",
    })
    expect(parsed.mode).toBe("local")
    expect(parsed.edition).toBe("community")
  })

  it("parses an oidc-mode signal with null endpoints", () => {
    const parsed = AuthMode.Signal.parse({
      mode: "oidc",
      edition: "enterprise",
      localLoginEnabled: false,
      issuer: null,
    })
    expect(parsed.localLoginEnabled).toBe(false)
  })

  it("rejects an invalid mode", () => {
    expect(() =>
      AuthMode.Signal.parse({
        mode: "bogus",
        edition: "community",
        localLoginEnabled: true,
        issuer: null,
      }),
    ).toThrow()
  })
})

describe("AuthMode.isSecureUrl", () => {
  it("accepts HTTPS, and plain HTTP only to a loopback host when allowed", () => {
    expect(AuthMode.isSecureUrl("https://console.example.com", false)).toBe(true)
    expect(AuthMode.isSecureUrl("http://console.example.com", true)).toBe(false)
    expect(AuthMode.isSecureUrl("http://127.0.0.1:5173", false)).toBe(false)
    expect(AuthMode.isSecureUrl("http://127.0.0.1:5173", true)).toBe(true)
    expect(AuthMode.isSecureUrl("http://localhost:5173", true)).toBe(true)
    expect(AuthMode.isSecureUrl("https://user:pw@console.example.com", false)).toBe(false)
    expect(AuthMode.isSecureUrl("javascript:alert(1)", true)).toBe(false)
    expect(AuthMode.isSecureUrl("not a url", true)).toBe(false)
  })
})
