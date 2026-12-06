import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import { threatFeedAccess } from "./threat-feed-view"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/web-search"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: ThreatFeedsCard } = await import("./ThreatFeedsCard.svelte")

function cardFor(webThreatFeeds: string, permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { licenseFeatureAccess: { webThreatFeeds }, permissionFlags }
  return render(ThreatFeedsCard).body
}

describe("threat feed management", () => {
  it("lets manage_security add and run feeds only with the webThreatFeeds licence", () => {
    expect(threatFeedAccess(true, { manage_security: true })).toEqual({ view: true, manage: true })
    expect(threatFeedAccess(false, { manage_security: true })).toEqual({ view: false, manage: false })
    expect(cardFor("available", { manage_security: true })).toContain("Add feed")
  })

  it("keeps a security reader or an AI administrator from adding or changing feeds", () => {
    expect(threatFeedAccess(true, { view_configuration: true })).toEqual({ view: true, manage: false })
    expect(threatFeedAccess(true, { manage_ai: true })).toEqual({ view: false, manage: false })
    expect(cardFor("available", { view_configuration: true })).not.toContain("Add feed")
    expect(cardFor("available", { manage_ai: true })).not.toContain("Add feed")
  })

  it("shows the licence card instead of the feeds without the webThreatFeeds licence", () => {
    const body = cardFor("needs_enterprise", { manage_security: true })
    expect(body).not.toContain("Add feed")
    expect(body).not.toContain('data-testid="threat-feed-active"')
  })
})
