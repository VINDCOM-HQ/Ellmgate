import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"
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

type Viewer = {
  readonly managePlatform: boolean
  readonly activationServerConfigured: boolean
  readonly licensed: boolean
  readonly tier?: License.Tier
  readonly status?: string
  readonly expiresAt?: string | null
  readonly licensedTo?: string | null
}

function pageData(viewer: Viewer) {
  const tier = viewer.tier ?? "community"
  const features = viewer.licensed ? License.featuresForTier(tier) : { ...License.UNLICENSED_FEATURES }
  return {
    softwareLicence: { model: "fair-code", documents: [] },
    license: {
      tier,
      licensed: viewer.licensed,
      status: viewer.status ?? "active",
      expiresAt: viewer.expiresAt ?? null,
      licensedTo: viewer.licensedTo ?? null,
      features,
      featureAccess: buildFeatureAccessMap({ tier, enforced: false, licensed: viewer.licensed, features }),
      featureCatalog: License.FEATURE_CATALOG,
      lastCheckAt: null,
      gracePeriodUntil: null,
      activationServerConfigured: viewer.activationServerConfigured,
      activationServerUrl: viewer.activationServerConfigured ? "https://activation.example.com" : null,
      enforced: false,
    },
  }
}

function renderFor(viewer: Viewer, form: Record<string, unknown> | null = null): string {
  appPage.data = { permissionFlags: { manage_platform: viewer.managePlatform, view_configuration: true } }
  return render(LicensePage, { props: { data: pageData(viewer), form } }).body
}

function submitButton(body: string, label: string): string {
  const button = [...body.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .find((tag) => tag.includes(label))
  if (!button) throw new Error(`no button labelled ${label}`)
  return button.slice(0, button.indexOf(">") + 1)
}

const enabled = (tag: string) => !/\sdisabled(=|\s|>)/.test(tag)

const manager = { managePlatform: true, activationServerConfigured: true } as const

describe("/license page activation actions", () => {
  it("offers licence activation to a caller with manage_platform while an activation server is configured", () => {
    const body = renderFor({ ...manager, licensed: false })
    expect(enabled(submitButton(body, "Activate Community license"))).toBe(true)
    expect(enabled(submitButton(body, "Register interest"))).toBe(true)
    expect(body).toContain("VINDCOM activation service")
    expect(body).toContain("https://activation.example.com")
    expect(body).not.toContain("Changing the licence needs the Manage the platform permission")
  })

  it("disables activation, the Enterprise request and deactivation for a caller without manage_platform", () => {
    const unactivated = renderFor({ managePlatform: false, activationServerConfigured: true, licensed: false })
    expect(enabled(submitButton(unactivated, "Activate Community license"))).toBe(false)
    expect(enabled(submitButton(unactivated, "Register interest"))).toBe(false)
    expect(unactivated).toContain("Read only. Changing the licence needs the Manage the platform permission.")
    const active = renderFor({ managePlatform: false, activationServerConfigured: true, licensed: true })
    expect(enabled(submitButton(active, "Deactivate license"))).toBe(false)
  })

  it("disables activation and the Enterprise request when no activation server is configured", () => {
    const body = renderFor({ managePlatform: true, activationServerConfigured: false, licensed: false })
    expect(enabled(submitButton(body, "Activate Community license"))).toBe(false)
    expect(enabled(submitButton(body, "Register interest"))).toBe(false)
    expect(body).toContain("No activation server in this test build")
  })

  it("keeps the activation anchor the sidebar links to in every state", () => {
    const states: Viewer[] = [
      { ...manager, licensed: false },
      { ...manager, licensed: true },
      { ...manager, licensed: true, tier: "enterprise" },
      { ...manager, licensed: false, status: "expired" },
    ]
    states.forEach((viewer) => {
      expect(renderFor(viewer)).toContain('id="license-activation"')
    })
  })

  it("keeps the Enterprise key form behind its disclosure until a key activation fails", () => {
    const closed = renderFor({ ...manager, licensed: true })
    expect(submitButton(closed, "Already have a license key?")).toContain('aria-expanded="false"')
    expect(closed).not.toContain('name="licenseKey"')
    const failed = renderFor({ ...manager, licensed: true }, { error: "This licence key has been revoked." })
    expect(failed).toContain("This licence key has been revoked.")
  })
})

describe("/license page summary", () => {
  it("says a deployment with no licence is not activated and has no enabled features", () => {
    const body = renderFor({ ...manager, licensed: false })
    expect(body).toContain("Not activated")
    expect(body).toContain("Activate Community to start.")
    expect(body).toContain("None yet.")
    expect(body).not.toContain("Deactivate license")
  })

  it("shows the edition, status, holder and enabled features of an active Community licence", () => {
    const body = renderFor({ ...manager, licensed: true, licensedTo: "Corp Pty Ltd" })
    expect(body).toContain("Community")
    expect(body).toContain("Active")
    expect(body).toContain("Corp Pty Ltd")
    expect(body).toContain("Never")
    expect(body).toContain("Console assistant")
    expect(body).toContain("Enterprise features stay locked until Enterprise is activated.")
    expect(body).not.toContain("Activate Community license")
    expect(enabled(submitButton(body, "Deactivate license"))).toBe(true)
  })

  it("summarises what Enterprise adds and links to the editions page instead of a feature matrix", () => {
    const body = renderFor({ ...manager, licensed: true })
    expect(body).toContain("What Enterprise adds")
    expect(body).toContain("Identity and security")
    expect(body).toContain("OIDC / SSO")
    expect(body).toContain('href="https://ellmgate.ai/pricing"')
    expect(body).not.toContain("Feature matrix")
    expect(body).not.toContain("<table")
  })

  it("hides the Enterprise offer and explains replacing the key once Enterprise is active", () => {
    const body = renderFor({ ...manager, licensed: true, tier: "enterprise" })
    expect(body).toContain("Every Enterprise feature is on.")
    expect(body).toContain("Replace or deactivate")
    expect(body).toContain("To replace this licence, deactivate it, then activate the new key.")
    expect(body).toContain("Shadow AI discovery")
    expect(body).not.toContain("Register interest")
    expect(body).not.toContain("What Enterprise adds")
  })

  it("flags an expired licence and offers Community activation again", () => {
    const body = renderFor({ ...manager, licensed: false, status: "expired", expiresAt: "2026-01-01T00:00:00.000Z" })
    expect(body).toContain("Expired")
    expect(body).toContain("Agent sessions are blocked until a valid licence is activated.")
    expect(enabled(submitButton(body, "Activate Community license"))).toBe(true)
    expect(body).not.toContain("Deactivate license")
  })

  it("reports each form outcome in the activation section", () => {
    expect(renderFor({ ...manager, licensed: true }, { success: true, tier: "community", community: true })).toContain(
      "Community licence activated.",
    )
    expect(renderFor({ ...manager, licensed: true, tier: "enterprise" }, { success: true, tier: "enterprise" })).toContain(
      "Enterprise license activated successfully.",
    )
    const requested = renderFor({ ...manager, licensed: true }, { success: true, enterpriseRequest: true, requestId: "req-42" })
    expect(requested).toContain("Interest registered.")
    expect(requested).toContain("Request ID: req-42")
  })
})
