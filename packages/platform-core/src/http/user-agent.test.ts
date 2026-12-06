import { describe, expect, it } from "bun:test"
import { UserAgent } from "./user-agent"

describe("UserAgent.of", () => {
  it("names the product, the component and the version", () => {
    expect(UserAgent.of("Threat-Feed", "1.4.2")).toBe("Ellmgate-Threat-Feed/1.4.2")
    expect(UserAgent.of("Admin-Console", "2.0.0-rc.1+build.7")).toBe("Ellmgate-Admin-Console/2.0.0-rc.1+build.7")
  })

  it("never lets a version break the header token", () => {
    expect(UserAgent.of("Admin-Console", "1.0 (Mozilla)")).toBe("Ellmgate-Admin-Console/unknown")
    expect(UserAgent.of("Admin-Console", "")).toBe("Ellmgate-Admin-Console/unknown")
    expect(UserAgent.of("Admin-Console", "1".repeat(65))).toBe("Ellmgate-Admin-Console/unknown")
  })

  it("refuses a component that is not a header token", () => {
    expect(() => UserAgent.of("Threat Feed", "1.0.0")).toThrow()
    expect(() => UserAgent.of("", "1.0.0")).toThrow()
  })
})

describe("UserAgent.current", () => {
  it("names the component with the product version", () => {
    expect(UserAgent.current("Alerts")).toMatch(/^Ellmgate-Alerts\/[0-9A-Za-z.+-]+$/)
  })
})
