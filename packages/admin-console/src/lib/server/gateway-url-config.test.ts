import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gatewayUrlSchema, requireGatewayUrl } from "./gateway-url-config"

describe("gatewayUrlSchema", () => {
  test("accepts http and https origins and returns the normalised origin", () => {
    expect(gatewayUrlSchema.parse("https://gateway.example.com")).toBe("https://gateway.example.com")
    expect(gatewayUrlSchema.parse("https://gateway.example.com/")).toBe("https://gateway.example.com")
    expect(gatewayUrlSchema.parse("  http://gateway.corp.internal:8787/  ")).toBe("http://gateway.corp.internal:8787")
    expect(gatewayUrlSchema.parse("HTTPS://Gateway.Example.com:443")).toBe("https://gateway.example.com")
    expect(gatewayUrlSchema.parse("http://localhost:8787")).toBe("http://localhost:8787")
  })

  test.each([
    ["a missing value", undefined],
    ["a blank value", "   "],
  ])("refuses %s as required", (_label, value) => {
    const result = gatewayUrlSchema.safeParse(value)
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toContain("GATEWAY_URL is required")
  })

  test.each([
    ["no scheme", "gateway.example.com"],
    ["another scheme", "ftp://gateway.example.com"],
    ["a script scheme", "javascript:alert(1)"],
    ["credentials", "https://user:secret@gateway.example.com"],
    ["a username", "https://user@gateway.example.com"],
    ["a path", "https://gateway.example.com/v1"],
    ["a double slash path", "https://gateway.example.com//"],
    ["a query", "https://gateway.example.com/?x=1"],
    ["an empty query", "https://gateway.example.com/?"],
    ["a fragment", "https://gateway.example.com/#top"],
    ["an empty fragment", "https://gateway.example.com#"],
  ])("refuses a URL with %s", (_label, value) => {
    const result = gatewayUrlSchema.safeParse(value)
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toContain("GATEWAY_URL must be an http or https origin")
  })
})

describe("requireGatewayUrl", () => {
  test("returns the normalised origin when GATEWAY_URL is set", () => {
    expect(requireGatewayUrl({ GATEWAY_URL: "https://gateway.example.com/" })).toBe("https://gateway.example.com")
  })

  test("refuses to start without GATEWAY_URL", () => {
    expect(() => requireGatewayUrl({})).toThrow("GATEWAY_URL is required")
  })

  test("refuses to start with an invalid GATEWAY_URL", () => {
    expect(() => requireGatewayUrl({ GATEWAY_URL: "https://gateway.example.com/?next=evil" })).toThrow(
      "GATEWAY_URL must be an http or https origin",
    )
  })

  test("refuses to start when only the renamed variable is set, naming the new one", () => {
    expect(() => requireGatewayUrl({ GATEWAY_PUBLIC_URL: "https://gateway.example.com" })).toThrow(
      "GATEWAY_PUBLIC_URL was renamed to GATEWAY_URL",
    )
  })

  test("refuses to start when both variables are set, asking to remove the old one", () => {
    expect(() =>
      requireGatewayUrl({
        GATEWAY_URL: "https://gateway.example.com",
        GATEWAY_PUBLIC_URL: "https://gateway.example.com",
      }),
    ).toThrow("Remove GATEWAY_PUBLIC_URL")
  })

  test("a blank renamed variable is treated as unset", () => {
    expect(requireGatewayUrl({ GATEWAY_URL: "https://gateway.example.com", GATEWAY_PUBLIC_URL: "  " })).toBe(
      "https://gateway.example.com",
    )
  })
})

describe("console start-up", () => {
  const startup = readFileSync(join(import.meta.dir, "startup-tasks.ts"), "utf8")

  test("checks GATEWAY_URL as a fatal task before any migration runs", () => {
    const check = startup.indexOf('"gateway URL check"')
    expect(check).toBeGreaterThan(-1)
    expect(startup.slice(startup.lastIndexOf("runFatalTask(", check), check).trim()).toBe("runFatalTask(")
    expect(check).toBeLessThan(startup.indexOf('"auto-migration"'))
    expect(startup).toContain("requireGatewayUrl(envForIdentityProvider())")
  })
})
