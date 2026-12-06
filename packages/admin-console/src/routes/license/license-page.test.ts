import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { License } from "@vindcom/platform-core/schemas/license"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/license"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ goto: async () => {}, refreshAll: async () => {} }))
mock.module("$app/forms", () => ({ enhance: () => ({ destroy: () => {} }) }))

const { default: LicensePage } = await import("./+page.svelte")

type Viewer = { readonly managePlatform: boolean; readonly activationServerConfigured: boolean; readonly licensed: boolean }

function pageData(viewer: Viewer) {
  return {
    softwareLicence: { model: "fair-code", documents: [] },
    license: {
      tier: "community",
      licensed: viewer.licensed,
      status: viewer.licensed ? "active" : "not_activated",
      expiresAt: null,
      features: {},
      featureAccess: {},
      featureCatalog: License.FEATURE_CATALOG,
      lastCheckAt: null,
      gracePeriodUntil: null,
      activationServerConfigured: viewer.activationServerConfigured,
      activationServerUrl: viewer.activationServerConfigured ? "https://activation.example.com" : null,
      enforced: false,
    },
  }
}

function renderFor(viewer: Viewer): string {
  appPage.data = { permissionFlags: { manage_platform: viewer.managePlatform, view_configuration: true } }
  return render(LicensePage, { props: { data: pageData(viewer), form: null } }).body
}

function submitButton(body: string, label: string): string {
  const button = [...body.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .find((tag) => tag.includes(label))
  if (!button) throw new Error(`no button labelled ${label}`)
  return button.slice(0, button.indexOf(">") + 1)
}

const enabled = (tag: string) => !/\sdisabled(=|\s|>)/.test(tag)

describe("/license page activation actions", () => {
  it("offers licence activation to a caller with manage_platform while an activation server is configured", () => {
    const body = renderFor({ managePlatform: true, activationServerConfigured: true, licensed: false })
    expect(enabled(submitButton(body, "Activate Community license"))).toBe(true)
    expect(body).toContain("VINDCOM activation service")
    expect(body).not.toContain("Changing the licence needs the manage platform permission")
  })

  it("disables activation, the Enterprise request and deactivation for a caller without manage_platform", () => {
    const unactivated = renderFor({ managePlatform: false, activationServerConfigured: true, licensed: false })
    expect(enabled(submitButton(unactivated, "Activate Community license"))).toBe(false)
    expect(enabled(submitButton(unactivated, "Register interest"))).toBe(false)
    expect(unactivated).toContain("Changing the licence needs the manage platform permission")
    const active = renderFor({ managePlatform: false, activationServerConfigured: true, licensed: true })
    expect(enabled(submitButton(active, "Deactivate license"))).toBe(false)
  })

  it("disables activation and the Enterprise request when no activation server is configured", () => {
    const body = renderFor({ managePlatform: true, activationServerConfigured: false, licensed: false })
    expect(enabled(submitButton(body, "Activate Community license"))).toBe(false)
    expect(enabled(submitButton(body, "Register interest"))).toBe(false)
    expect(body).toContain("No activation server in this test build")
  })
})
