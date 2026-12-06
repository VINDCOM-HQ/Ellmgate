import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { buildActivationAttributionPayload, resolveAdminConsoleUrl } from "./activation-attribution"
import { resolveAdminConsoleVersion } from "./activation-console-version"
import consolePackage from "../../../package.json" with { type: "json" }
import { bindRequestClientAddress } from "./client-address"

const FALLBACK = "https://console.fallback.example"

function requestWithOrigin(origin?: string): Request {
  const headers: Record<string, string> = origin === undefined ? {} : { origin }
  const request = new Request("https://console.example.com/license", { headers })
  bindRequestClientAddress(request, "198.51.100.22")
  return request
}

describe("buildActivationAttributionPayload", () => {
  let savedVersion: string | undefined

  beforeEach(() => {
    savedVersion = process.env.ADMIN_CONSOLE_VERSION
  })

  afterEach(() => {
    if (savedVersion === undefined) delete process.env.ADMIN_CONSOLE_VERSION
    else process.env.ADMIN_CONSOLE_VERSION = savedVersion
  })

  test("includes admin email, company name, client ip, origin and the console version", () => {
    process.env.ADMIN_CONSOLE_VERSION = "2.4.0"
    const payload = buildActivationAttributionPayload(requestWithOrigin("https://console.example.com"), {
      email: "admin@acme.example",
      companyName: "Acme Corp",
    })

    expect(payload).toEqual({
      registrantEmail: "admin@acme.example",
      companyName: "Acme Corp",
      adminConsoleIp: "198.51.100.22",
      adminConsoleUrl: "https://console.example.com",
      adminConsoleVersion: "2.4.0",
    })
  })

  test("falls back to ADMIN_CONSOLE_URL when Origin is the opaque 'null'", () => {
    const payload = buildActivationAttributionPayload(requestWithOrigin("null"), {
      email: "admin@acme.example",
      companyName: "Acme Corp",
      fallbackAdminConsoleUrl: FALLBACK,
    })
    expect(payload.adminConsoleUrl).toBe(FALLBACK)
  })

  test.each(["file:///etc/passwd", "chrome-extension://abc", "not a url"])(
    "falls back to ADMIN_CONSOLE_URL when Origin is %s",
    (origin) => {
      expect(resolveAdminConsoleUrl(requestWithOrigin(origin), FALLBACK)).toBe(FALLBACK)
    },
  )

  test("falls back when Origin is absent and omits a non-http fallback", () => {
    expect(resolveAdminConsoleUrl(requestWithOrigin(), FALLBACK)).toBe(FALLBACK)
    expect(resolveAdminConsoleUrl(requestWithOrigin("null"), "ftp://console.example")).toBeUndefined()
  })
})

describe("resolveAdminConsoleVersion", () => {
  test("uses the configured version, trims it and caps it at 64 characters", () => {
    expect(resolveAdminConsoleVersion(" 2.4.0 ")).toBe("2.4.0")
    expect(resolveAdminConsoleVersion("v".repeat(80))).toHaveLength(64)
  })

  test("falls back to the default version when blank", () => {
    expect(resolveAdminConsoleVersion("")).toBe(consolePackage.version)
    expect(resolveAdminConsoleVersion("   ")).toBe(consolePackage.version)
  })
})
