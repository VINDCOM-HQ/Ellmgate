import { describe, expect, it } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { GatewayUrlMissingError, parseGatewayUrl } from "./gateway-url"

describe("parseGatewayUrl", () => {
  it("keeps an https gateway URL and drops the trailing slash", () => {
    expect(parseGatewayUrl(" https://gateway.corp.example/ ", { allowLoopbackHttp: false })).toBe(
      "https://gateway.corp.example",
    )
  })

  it("keeps a path prefix on the gateway URL", () => {
    expect(parseGatewayUrl("https://corp.example/gw/", { allowLoopbackHttp: false })).toBe("https://corp.example/gw")
  })

  it.each([["http://127.0.0.1:8080"], ["http://[::1]:8080"]])(
    "allows the loopback http URL %p in development",
    (raw) => {
      expect(parseGatewayUrl(raw, { allowLoopbackHttp: true })).toBe(raw)
    },
  )

  it.each([
    ["http://127.0.0.1:8080", false],
    ["http://localhost:8080", true],
    ["http://127.1:8080", true],
    ["http://0x7f000001:8080", true],
    ["http://gateway.corp.example", false],
    ["http://gateway.corp.example", true],
    ["ws://gateway.corp.example", true],
    ["javascript:alert(1)", true],
    [credentialUrl({ scheme: "https", user: "user", password: "secret", host: "gateway.corp.example" }), false],
    ["gateway.corp.example", false],
    ["", false],
    ["   ", false],
  ])("refuses %p (loopback http allowed: %p)", (raw, allowLoopbackHttp) => {
    expect(() => parseGatewayUrl(raw, { allowLoopbackHttp })).toThrow(GatewayUrlMissingError)
  })

  it("refuses a missing value", () => {
    expect(() => parseGatewayUrl(undefined, { allowLoopbackHttp: true })).toThrow(GatewayUrlMissingError)
  })
})
