import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gatewayUrlEnvSchema, gatewayUrlSchema, requireGatewayUrl } from "./gateway-url-config"

function withNodeEnvironment(mode: string | undefined, check: () => void): void {
  const previousTransport = process.env.ELLMGATE_ENV
  if (mode === "development" || mode === "test") process.env.ELLMGATE_ENV = "development"
  else delete process.env.ELLMGATE_ENV
  const previous = process.env.NODE_ENV
  if (mode === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = mode
  try {
    check()
  } finally {
    if (previousTransport === undefined) delete process.env.ELLMGATE_ENV
    else process.env.ELLMGATE_ENV = previousTransport
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  }
}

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
    ["no explicit authority", "https:gateway.example.com"],
    ["another scheme", "ftp://gateway.example.com"],
    ["a script scheme", "javascript:alert(1)"],
    ["credentials", "https://user:secret@gateway.example.com"],
    ["a username", "https://user@gateway.example.com"],
    ["empty user information", "https://@gateway.example.com"],
    ["a path", "https://gateway.example.com/v1"],
    ["a path normalised away by URL parsing", "https://gateway.example.com/subpath/.."],
    ["a double slash path", "https://gateway.example.com//"],
    ["a query", "https://gateway.example.com/?x=1"],
    ["an empty query", "https://gateway.example.com/?"],
    ["a fragment", "https://gateway.example.com/#top"],
    ["an empty fragment", "https://gateway.example.com#"],
    ["a trailing control character", "https://gateway.example.com\u0000"],
    ["an abbreviated loopback host for HTTP", "http://127.1:8787"],
    ["a hexadecimal loopback host for HTTP", "http://0x7f000001:8787"],
    ["an encoded loopback host for HTTP", "http://%31%32%37.0.0.1:8787"],
  ])("refuses a URL with %s", (_label, value) => {
    const result = gatewayUrlSchema.safeParse(value)
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toContain("GATEWAY_URL must be an http or https origin")
  })
})

describe("configured Gateway transport", () => {
  test("normalises a bare HTTPS origin without upgrading an insecure origin", () => {
    withNodeEnvironment("production", () => {
      expect(gatewayUrlEnvSchema.parse({ GATEWAY_URL: " HTTPS://Gateway.Example.com:443/ " })).toEqual({
        GATEWAY_URL: "https://gateway.example.com",
        ELLMGATE_ALLOW_LOCAL_HTTP: "false",
      })
      expect(gatewayUrlEnvSchema.safeParse({ GATEWAY_URL: "http://gateway.example.com" }).success).toBe(false)
    })
  })

  test.each(["production", "staging", undefined])("refuses all HTTP origins in %s", (mode) => {
    withNodeEnvironment(mode, () => {
      for (const host of [
        "gateway.example.com",
        "gateway.internal",
        "192.168.0.10",
        "localhost",
        "127.0.0.1",
        "[::1]",
      ]) {
        const url = `http://${host}:8787`
        const source = { GATEWAY_URL: url, ELLMGATE_ALLOW_LOCAL_HTTP: "true", NODE_ENV: "development" }
        expect(gatewayUrlEnvSchema.safeParse(source).success).toBe(false)
        expect(() => requireGatewayUrl(source)).toThrow("GATEWAY_URL must use HTTPS")
      }
    })
  })

  test("refuses a production loopback exception flag even when the configured URL uses HTTPS", () => {
    withNodeEnvironment("production", () => {
      expect(() =>
        requireGatewayUrl({ GATEWAY_URL: "https://gateway.example.com", ELLMGATE_ALLOW_LOCAL_HTTP: "true" }),
      ).toThrow("ELLMGATE_ALLOW_LOCAL_HTTP=true is allowed only in explicit development mode")
    })
  })

  test.each(["development", "test"])("allows only explicit HTTP on loopback in %s", (mode) => {
    withNodeEnvironment(mode, () => {
      for (const host of ["127.0.0.1", "[::1]"]) {
        const url = `http://${host}:8787`
        const optedIn = { GATEWAY_URL: url, ELLMGATE_ALLOW_LOCAL_HTTP: "true" }
        expect(gatewayUrlEnvSchema.parse(optedIn).GATEWAY_URL).toBe(url)
        expect(requireGatewayUrl(optedIn)).toBe(url)
        expect(gatewayUrlEnvSchema.safeParse({ GATEWAY_URL: url }).success).toBe(false)
        expect(gatewayUrlEnvSchema.safeParse({ ...optedIn, ELLMGATE_ALLOW_LOCAL_HTTP: "false" }).success).toBe(false)
      }
      for (const host of [
        "gateway.example.com",
        "gateway.internal",
        "192.168.0.10",
        "0.0.0.0",
        "localhost",
        "localhost.example.com",
      ]) {
        expect(
          gatewayUrlEnvSchema.safeParse({ GATEWAY_URL: `http://${host}:8787`, ELLMGATE_ALLOW_LOCAL_HTTP: "true" })
            .success,
        ).toBe(false)
      }
    })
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
