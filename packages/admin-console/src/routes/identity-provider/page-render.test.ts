import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
const appPage: { data: Record<string, unknown> } = { data: {} }
mock.module("$app/state", () => ({ page: appPage }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))
const { default: IdentityProviderPage } = await import("./+page.svelte")

describe("identity provider page rendering", () => {
  it("renders the Enterprise gate for missing, unavailable and unlicensed access", () => {
    for (const access of [undefined, "unavailable", "needs_enterprise", "invalid"]) {
      appPage.data = { licenseFeatureAccess: { oidcSso: access }, identityProviderSaved: false }
      const html = render(IdentityProviderPage).body
      expect(html).toContain("Identity Provider (single sign-on)")
      expect(html).not.toContain('id="admin-client"')
    }
  })
  it("retains saved-configuration removal while unlicensed without rendering configuration fields", () => {
    appPage.data = { licenseFeatureAccess: { oidcSso: "needs_enterprise" }, identityProviderSaved: true }
    const html = render(IdentityProviderPage).body
    expect(html).toContain("Remove saved identity provider")
    expect(html).not.toContain('id="admin-client"')
  })
  it("renders the licensed loading state without a server-render exception", () => {
    appPage.data = { licenseFeatureAccess: { oidcSso: "available" }, identityProviderSaved: true }
    const html = render(IdentityProviderPage).body
    expect(html).toContain("Identity Provider")
    expect(html).not.toContain("Activate Enterprise")
  })
})
afterAll(() => mock.restore())
