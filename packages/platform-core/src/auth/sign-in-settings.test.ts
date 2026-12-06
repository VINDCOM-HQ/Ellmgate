import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { SignInSettings } from "./sign-in-settings"

const fixture = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../test/fixtures/auth/sign-in-settings.json"), "utf-8"),
) as { valid: { name: string; document: unknown }[]; invalid: { name: string; document: unknown }[] }

describe("SignInSettings.parse", () => {
  for (const { name, document } of fixture.valid) {
    it(`accepts ${name}`, () => {
      expect(SignInSettings.parse(document, { allowLoopbackHttp: false })).toEqual(document as SignInSettings.Document)
    })
  }

  for (const { name, document } of fixture.invalid) {
    it(`refuses ${name}`, () => {
      expect(SignInSettings.parse(document, { allowLoopbackHttp: false })).toBeNull()
    })
  }

  it("allows plain http to a loopback console only when asked", () => {
    const local = {
      consoleUrl: "http://127.0.0.1:5173",
      edition: "community",
      provider: "local",
      issuer: "http://127.0.0.1:5173",
      clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
      scopes: ["openid"],
      apiAudience: "ellmgate-gateway",
      tokenExchange: null,
    }
    expect(SignInSettings.parse(local, { allowLoopbackHttp: false })).toBeNull()
    expect(SignInSettings.parse(local, { allowLoopbackHttp: true })).toEqual(local as SignInSettings.Document)
  })

  it("requires the local issuer on the console origin", () => {
    const [community] = fixture.valid
    const moved = { ...(community?.document as object), issuer: "https://other.example.com" }
    expect(SignInSettings.parse(moved, { allowLoopbackHttp: false })).toBeNull()
  })
})

describe("SignInSettings.discoveryUrl", () => {
  it("discovers from the issuer by appending the well-known path", () => {
    const [, enterprise] = fixture.valid
    const parsed = SignInSettings.parse(enterprise?.document, { allowLoopbackHttp: false })
    expect(parsed && SignInSettings.discoveryUrl(parsed)).toBe(
      "https://login.example.com/tenant/v2.0/.well-known/openid-configuration",
    )
  })
})
