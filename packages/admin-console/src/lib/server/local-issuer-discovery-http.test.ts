import { describe, it, expect, mock, beforeEach } from "bun:test"

let authMode: "local" | "sso" = "local"
let consoleUrl = "https://console.test"

mock.module("./auth-mode", () => ({ resolveAuthMode: () => authMode }))

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: consoleUrl }) }))

const { discoveryResponse } = await import("./local-issuer-discovery-http")
const { LocalIssuerDiscovery } = await import("./local-issuer-discovery")

describe("local issuer discovery", () => {
  beforeEach(() => {
    authMode = "local"
    consoleUrl = "https://console.test"
  })

  it("serves OpenID Connect discovery whose issuer is the console URL", async () => {
    const response = discoveryResponse(null)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("public, max-age=300")
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    const body = await response.json()
    expect(body.issuer).toBe("https://console.test")
    expect(body.token_endpoint).toBe("https://console.test/api/oidc/token")
    expect(body.authorization_challenge_endpoint).toBe("https://console.test/api/oidc/authorize-challenge")
    expect(body.jwks_uri).toBe("https://console.test/api/oidc/jwks")
    expect(body.revocation_endpoint).toBe("https://console.test/api/oidc/revoke")
    expect(body.revocation_endpoint_auth_methods_supported).toEqual(["none"])
    expect(body).not.toHaveProperty("authorization_endpoint")
    expect(body).not.toHaveProperty("device_authorization_endpoint")
  })

  it("advertises no password grant and only public clients", async () => {
    const body = await discoveryResponse(null).json()
    expect(body.grant_types_supported).toEqual(["authorization_code", "refresh_token"])
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"])
    expect(body.code_challenge_methods_supported).toEqual(["S256"])
  })

  it("serves RFC 8414 metadata only at the issuer's own inserted path", async () => {
    expect(discoveryResponse("").status).toBe(200)
    expect(discoveryResponse("admin").status).toBe(404)
    consoleUrl = "https://h.example/admin/"
    expect(discoveryResponse("admin").status).toBe(200)
    expect(discoveryResponse("").status).toBe(404)
    expect((await discoveryResponse("admin").json()).issuer).toBe("https://h.example/admin")
  })

  it("is not served when the console uses an external identity provider", async () => {
    authMode = "sso"
    const response = discoveryResponse(null)
    expect(response.status).toBe(404)
    expect((await response.json()).error.code).toBe("local_issuer_disabled")
  })

  it("computes the RFC 8414 insertion path from the issuer", () => {
    expect(LocalIssuerDiscovery.issuerPath("https://h.example")).toBe("")
    expect(LocalIssuerDiscovery.issuerPath("https://h.example/a/b/")).toBe("/a/b")
  })
})
