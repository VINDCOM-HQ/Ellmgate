import { afterAll, describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

const page = { data: { licenseFeatureAccess: { documentRendering: "needs_enterprise" }, permissionFlags: { manage_security: true } } }
mock.module("$app/state", () => ({ page }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
registerSvelteSsr()
const { default: Card } = await import("./PagePreviewsCard.svelte")

describe("Document preview visibility", () => {
  for (const access of ["needs_enterprise", "needs_community", "unavailable", "unknown"]) {
    it(`renders no preview settings or upsell for ${access}`, () => {
      page.data.licenseFeatureAccess.documentRendering = access
      expect(render(Card).body).not.toContain("Document page previews")
      expect(render(Card).body).not.toContain("Activate")
    })
  }
  it("renders concise settings and requirement details for the activated entitlement", () => {
    page.data.licenseFeatureAccess.documentRendering = "available"
    const html = render(Card).body
    expect(html).toContain("Document page previews")
    expect(html).toContain("Requirements and privacy")
    expect(html).toContain("at least four files")
    expect(html).toContain("data-loss checks read text, not images")
  })
})
afterAll(() => mock.restore())
