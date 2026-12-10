import { describe, it, expect, mock, beforeEach } from "bun:test"
import { allowedAuthMutationOrigins, isAllowedAuthMutationOrigin } from "./auth-mutation-origin"

mock.module("#runtime-env", () => ({
  env: () => ({ ADMIN_CONSOLE_URL: "http://localhost:5000" }),
}))

function requestAt(url: string, origin: string | null): Request {
  const headers = new Headers()
  if (origin !== null) headers.set("Origin", origin)
  return new Request(url, { method: "POST", headers })
}

describe("auth-mutation-origin", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "development"
    delete process.env.ADDITIONAL_CORS_ORIGINS
  })

  it("allows the configured admin console origin", () => {
    const request = requestAt("http://localhost:5000/api/v1/browser-sessions/current", "http://localhost:5000")
    expect(isAllowedAuthMutationOrigin(request)).toBe(true)
  })

  it("does not trust an origin derived from the request host when it differs from ADMIN_CONSOLE_URL", () => {
    process.env.NODE_ENV = "production"
    const request = requestAt(
      "http://forged-host.example:5000/api/v1/browser-sessions/current",
      "http://forged-host.example:5000",
    )
    expect(isAllowedAuthMutationOrigin(request)).toBe(false)
    expect(allowedAuthMutationOrigins().has("http://forged-host.example:5000")).toBe(false)
  })

  it("anchors production on ADMIN_CONSOLE_URL, the desktop shell and explicitly configured origins only", () => {
    process.env.NODE_ENV = "production"
    process.env.ADDITIONAL_CORS_ORIGINS = "https://console-alias.corp.example, not a url"
    const request = requestAt("http://127.0.0.1:5000/api/v1/browser-sessions/current", "http://127.0.0.1:5000")
    expect([...allowedAuthMutationOrigins()].sort()).toEqual(
      [
        "http://127.0.0.1:4455",
        "http://localhost:4455",
        "http://localhost:5000",
        "https://console-alias.corp.example",
        "tauri://localhost",
      ].sort(),
    )
    expect(isAllowedAuthMutationOrigin(request)).toBe(false)
  })

  it("refuses Origin: null even when non-http entries are configured", () => {
    for (const nodeEnv of ["production", "development"]) {
      process.env.NODE_ENV = nodeEnv
      process.env.ADDITIONAL_CORS_ORIGINS = "tauri://localhost,vscode-webview://abc123,app://bundle,null"
      const request = requestAt("http://localhost:5000/api/v1/browser-sessions/current", "null")
      expect(isAllowedAuthMutationOrigin(request)).toBe(false)
      expect(allowedAuthMutationOrigins().has("null")).toBe(false)
    }
  })

  it("does not accept a plain http additional origin in production", () => {
    process.env.NODE_ENV = "production"
    process.env.ADDITIONAL_CORS_ORIGINS = "http://console-alias.corp.example"
    const request = requestAt(
      "http://localhost:5000/api/v1/browser-sessions/current",
      "http://console-alias.corp.example",
    )
    expect(isAllowedAuthMutationOrigin(request)).toBe(false)
  })

  it("accepts a plain http additional origin in development", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "http://console-alias.corp.example"
    const request = requestAt(
      "http://localhost:5000/api/v1/browser-sessions/current",
      "http://console-alias.corp.example",
    )
    expect(isAllowedAuthMutationOrigin(request)).toBe(true)
  })

  it("rejects missing Origin", () => {
    const request = requestAt("http://localhost:5000/api/v1/browser-sessions/current", null)
    expect(isAllowedAuthMutationOrigin(request)).toBe(false)
  })

  it("rejects untrusted origins", () => {
    const request = requestAt("http://localhost:5000/api/v1/browser-sessions/current", "https://evil.example")
    expect(isAllowedAuthMutationOrigin(request)).toBe(false)
  })
})
