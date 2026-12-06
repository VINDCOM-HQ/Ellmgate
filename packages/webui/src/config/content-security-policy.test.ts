import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { WebuiCsp } from "./content-security-policy"

const GATEWAY = "https://gateway.corp.example"
const CONSOLE = "https://console.corp.example"

const BASE_ENV = {
  VITE_ELLMGATE_GATEWAY_URL: `${GATEWAY}/`,
  VITE_ELLMGATE_ADMIN_CONSOLE_URL: CONSOLE,
}

function directive(policy: string, name: string): string {
  return policy.split("; ").find((part) => part.startsWith(`${name} `)) ?? ""
}

describe("WebuiCsp.connectOrigins", () => {
  it("allows exactly the gateway and admin console origins for a Community build", () => {
    expect(WebuiCsp.connectOrigins(BASE_ENV)).toEqual([GATEWAY, CONSOLE])
  })

  it.each([
    ["entra", { VITE_ELLMGATE_SSO_TENANT_ID: "t-1" }, "https://login.microsoftonline.com"],
    ["google", {}, "https://accounts.google.com"],
    ["okta", { VITE_ELLMGATE_SSO_DOMAIN: "corp.okta.com" }, "https://corp.okta.com"],
    ["keycloak", { VITE_ELLMGATE_SSO_DOMAIN: "sso.corp.example" }, "https://sso.corp.example"],
  ])("adds the %p identity provider origin for Enterprise sign-in", (provider, extra, origin) => {
    const origins = WebuiCsp.connectOrigins({
      ...BASE_ENV,
      ...extra,
      VITE_ELLMGATE_SSO_PROVIDER: provider,
      VITE_ELLMGATE_SSO_CLIENT_ID: "webui",
    })
    expect(origins).toEqual([GATEWAY, CONSOLE, origin])
  })

  it("uses an explicit discovery URL's origin", () => {
    const origins = WebuiCsp.connectOrigins({
      ...BASE_ENV,
      VITE_ELLMGATE_SSO_PROVIDER: "oidc",
      VITE_ELLMGATE_SSO_CLIENT_ID: "webui",
      VITE_ELLMGATE_SSO_DISCOVERY_URL: "https://idp.corp.example/realms/x/.well-known/openid-configuration",
    })
    expect(origins).toContain("https://idp.corp.example")
  })

  it("adds operator-listed extra origins, deduplicated", () => {
    const origins = WebuiCsp.connectOrigins({
      ...BASE_ENV,
      ELLMGATE_WEBUI_CONNECT_SRC: "https://tokens.idp.example, https://gateway.corp.example/x",
    })
    expect(origins).toEqual([GATEWAY, CONSOLE, "https://tokens.idp.example"])
  })

  it("keeps a loopback http origin exactly", () => {
    expect(WebuiCsp.connectOrigins({ VITE_ELLMGATE_GATEWAY_URL: "http://127.0.0.1:8080" })).toEqual([
      "http://127.0.0.1:8080",
    ])
  })

  it.each([
    ["VITE_ELLMGATE_GATEWAY_URL", "http://gateway.corp.example"],
    ["VITE_ELLMGATE_ADMIN_CONSOLE_URL", "ws://console.corp.example"],
    ["ELLMGATE_WEBUI_CONNECT_SRC", "https:"],
    ["ELLMGATE_WEBUI_CONNECT_SRC", "*"],
    ["ELLMGATE_WEBUI_CONNECT_SRC", "https://user:pw@idp.example"],
  ])("refuses %p = %p", (key, raw) => {
    expect(() => WebuiCsp.connectOrigins({ ...BASE_ENV, [key]: raw })).toThrow(WebuiCsp.InvalidOrigin)
  })
})

describe("WebuiCsp.policy", () => {
  it("never allows a bare scheme or wildcard in connect-src", () => {
    const connect = directive(WebuiCsp.policy(BASE_ENV, "header"), "connect-src")
    expect(connect).toBe(`connect-src 'self' ${GATEWAY} ${CONSOLE}`)
    for (const token of connect.split(" ").slice(1)) {
      expect(token).not.toMatch(/^(https?|wss?):$/)
      expect(token).not.toContain("*")
    }
  })

  it("forbids framing in the header and omits frame-ancestors from the meta policy", () => {
    expect(directive(WebuiCsp.policy(BASE_ENV, "header"), "frame-ancestors")).toBe("frame-ancestors 'none'")
    expect(WebuiCsp.policy(BASE_ENV, "meta")).not.toContain("frame-ancestors")
  })

  it("keeps the document directives the WebUI relies on", () => {
    const policy = WebuiCsp.policy(BASE_ENV, "header")
    expect(directive(policy, "img-src")).toBe("img-src 'self' data: blob:")
    expect(directive(policy, "font-src")).toBe("font-src 'self' data:")
    expect(directive(policy, "script-src")).toBe("script-src 'self'")
    expect(directive(policy, "object-src")).toBe("object-src 'none'")
  })
})

describe("WebuiCsp.withMetaPolicy", () => {
  const html = readFileSync(join(import.meta.dir, "..", "..", "index.html"), "utf8")

  it("replaces the permissive development meta policy in index.html", () => {
    const built = WebuiCsp.withMetaPolicy(html, BASE_ENV)
    expect(built).toContain(`content="${WebuiCsp.policy(BASE_ENV, "meta")}"`)
    expect(built).not.toContain("https: http: ws: wss:")
  })

  it("refuses a page without the meta policy so a build never ships it silently", () => {
    expect(() => WebuiCsp.withMetaPolicy("<html></html>", BASE_ENV)).toThrow()
  })
})
