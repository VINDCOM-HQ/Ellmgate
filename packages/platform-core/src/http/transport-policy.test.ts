import { describe, expect, it } from "bun:test"
import { developmentTransport, requireHttpTransport } from "./transport-policy"

describe("explicit development transport", () => {
  it.each([
    {},
    { NODE_ENV: "development" },
    { ELLMGATE_ENV: "test" },
    { ELLMGATE_ENV: "production" },
    { ELLMGATE_ENV: "development", NODE_ENV: "production" },
  ])("fails closed for %j", (env) => {
    expect(developmentTransport(env)).toBe(false)
    expect(() => requireHttpTransport("http://127.0.0.1:3000", env)).toThrow("HTTPS")
  })

  it("permits HTTP only in explicit development", () => {
    expect(developmentTransport({ ELLMGATE_ENV: "development" })).toBe(true)
    expect(requireHttpTransport("http://service:3000", { ELLMGATE_ENV: "development" }).protocol).toBe("http:")
  })

  it("accepts HTTPS and rejects malformed or credential-bearing endpoints", () => {
    expect(requireHttpTransport("https://service.example", {}).protocol).toBe("https:")
    for (const url of ["not a URL", "ftp://service", "https://user:password@service"]) {
      expect(() => requireHttpTransport(url, {})).toThrow()
    }
  })

  it("refuses an ambient certificate verification bypass", () => {
    expect(() => requireHttpTransport("https://service.example", { NODE_TLS_REJECT_UNAUTHORIZED: "0" })).toThrow(
      "verification",
    )
  })
})
