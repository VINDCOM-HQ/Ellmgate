import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const LOGIN = readFileSync(join(import.meta.dir, "login", "+page.svelte"), "utf8")
const CALLBACK = readFileSync(join(import.meta.dir, "auth", "callback", "+page.svelte"), "utf8")

describe("returning to the page that asked for sign-in", () => {
  it("leaves the login page with a full navigation, because the return target can be the OIDC authorize endpoint", () => {
    expect(LOGIN).not.toMatch(/goto\(target\b/)
    expect(LOGIN).toContain("window.location.replace(target)")
  })

  it("leaves the SSO callback with a full navigation for the same reason", () => {
    expect(CALLBACK).not.toMatch(/goto\(returnUrl\b/)
    expect(CALLBACK).toContain("window.location.replace(returnUrl)")
  })

  it("only ever navigates to a same-origin path checked by LoginReturn.safePath", () => {
    expect(LOGIN).toContain("LoginReturn.redirectFor(")
    expect(CALLBACK).toContain("LoginReturn.safePath(returnUrl, window.location.origin)")
  })
})
