import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/users"),
}

mock.module("$app/state", () => ({ page: appPage }))

const { default: UsersHelpSheet } = await import("./UsersHelpSheet.svelte")

const ENTERPRISE = { authMode: "oidc", ssoConfigured: true, licenseFeatureAccess: { oidcSso: "available" } }
const COMMUNITY = { authMode: "local", licenseFeatureAccess: { oidcSso: "needs_enterprise" } }

function helpFor(data: Record<string, unknown>): string {
  appPage.data = data
  return render(UsersHelpSheet, { props: { open: true } }).body
}

describe("UsersHelpSheet role matching", () => {
  it("says a group role without groups applies to nobody and permissions add up", () => {
    const html = helpFor(ENTERPRISE)
    expect(html).toContain("applies to <strong")
    expect(html).toContain("nobody</strong>")
    expect(html).toContain("their permissions add up")
  })

  it("explains matching without identity provider groups in Community", () => {
    const html = helpFor(COMMUNITY)
    expect(html).toContain("when they are picked on the role")
    expect(html).toContain("their permissions add up")
    expect(html).not.toContain("identity provider groups include")
  })

  it("no longer claims that roles without groups match everyone or that the most restrictive permission wins", () => {
    for (const data of [ENTERPRISE, COMMUNITY]) {
      const html = helpFor(data)
      expect(html).not.toContain("most restrictive permission wins")
      expect(html).not.toContain("Roles with no IdP groups match")
    }
  })
})
