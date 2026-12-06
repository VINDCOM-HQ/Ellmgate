import { test, expect, describe } from "bun:test"
import "./support/memory-keystore"

const { BrandingLoader } = await import("@vindcom/platform-core/branding/branding-loader")

describe("BrandingLoader", () => {
  test("getAppName returns Ellmgate", () => {
    expect(BrandingLoader.getAppName()).toBe("Ellmgate")
  })

  test("getWindowTitle returns Ellmgate", () => {
    expect(BrandingLoader.getWindowTitle()).toBe("Ellmgate")
  })

  test("getAsciiLogo returns ELLMGATE default", () => {
    expect(BrandingLoader.getAsciiLogo()).toContain("███████")
    expect(typeof BrandingLoader.getAsciiLogo()).toBe("string")
  })
})
