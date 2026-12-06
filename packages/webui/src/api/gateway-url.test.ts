import { describe, expect, it } from "bun:test"
import { GatewayPathError, resolveGatewayUrl } from "./gateway-url"

const BASE = "https://gw.example.com"

describe("resolveGatewayUrl", () => {
  it("joins a gateway API path to the gateway origin", () => {
    expect(resolveGatewayUrl(BASE, "/api/v1/sessions?limit=5")).toBe("https://gw.example.com/api/v1/sessions?limit=5")
  })

  it("keeps a gateway base path prefix", () => {
    expect(resolveGatewayUrl("https://host.example/gw/", "/api/v1/x")).toBe("https://host.example/gw/api/v1/x")
  })

  it.each([
    [".evil.example/x"],
    [".attacker.example/x"],
    ["//evil.example/api/v1/x"],
    ["@evil.example/api/v1/x"],
    ["http://evil.example/api/v1/x"],
    ["https://gw.example.com/api/v1/x"],
    ["/api/v1/../x"],
    ["/api/v1/%2e%2e/x"],
    ["/api/v1/..\\x"],
    ["/api/v1/\\\\evil.example/x"],
    ["/api/v2/x"],
    ["/v1/chat/completions"],
    ["/v1/sessions"],
    [""],
    ["api/v1/x"],
  ])("refuses %p", (path) => {
    expect(() => resolveGatewayUrl(BASE, path)).toThrow(GatewayPathError)
  })

  it("refuses a dot-segment escape from a prefixed gateway base", () => {
    expect(() => resolveGatewayUrl("https://host.example/gw", "/api/v1/../../other/api/v1/x")).toThrow(GatewayPathError)
  })
})
