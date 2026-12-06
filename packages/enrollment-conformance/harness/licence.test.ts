import { describe, expect, it } from "bun:test"
import { LicenceFixture } from "./licence"

describe("LicenceFixture.assertTestDatabase", () => {
  it("accepts only a console database whose name says test", () => {
    expect(() =>
      LicenceFixture.assertTestDatabase("postgres://u:p@127.0.0.1:5432/admin_console_conformance_test"),
    ).not.toThrow()
    expect(() => LicenceFixture.assertTestDatabase("postgres://u:p@127.0.0.1:5432/admin_console")).toThrow(/test/)
  })

  it("never names the URL in its error", () => {
    const failure = (() => {
      try {
        LicenceFixture.assertTestDatabase("postgres://user:secret-pw@127.0.0.1:5432/admin_console")
        return ""
      } catch (error) {
        return String(error)
      }
    })()
    expect(failure).not.toContain("secret-pw")
  })
})

describe("LicenceFixture.MARKER", () => {
  it("is not shaped like a sealed credential, so the startup reseal job leaves it alone", () => {
    expect(LicenceFixture.MARKER.startsWith("enc:v")).toBe(false)
  })
})
