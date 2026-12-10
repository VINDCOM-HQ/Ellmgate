import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import type {
  ConsoleExtensionPageRoute,
  ConsoleExtensionsModule,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "c0000000-0000-4000-8000-0000000000c2"

const NAV = License.ENTERPRISE_NAV_ROUTES[0]
if (NAV === undefined) throw new Error("no Enterprise navigation route")
const FEATURE = NAV.feature
const LABEL = License.featureLabelOf(FEATURE)

const state = { signedIn: true, tier: "enterprise" as License.Tier }

function context() {
  const features = License.featuresForTier(state.tier)
  const base = {
    tier: state.tier,
    status: "active",
    enforced: false,
    licensed: true,
    lastCheckAt: null,
    expiresAt: null,
    gracePeriodUntil: null,
    features,
  }
  return { ...base, featureAccess: buildFeatureAccessMap(base) }
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => {
    if (!state.signedIn) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicenseFeatures,
  getEffectiveLicenseContext: async () => context(),
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(context().features, feature)) throw licenseFeatureRequired("locked", feature)
    return context()
  },
}))

const { loadExtensionPage, runExtensionAction } = await import("./console-extension-route.ts")

const calls: string[] = []

function claimed(overrides: Partial<ConsoleExtensionPageRoute> = {}): ConsoleExtensionPageRoute {
  return {
    feature: FEATURE,
    label: LABEL,
    view: "probe.home",
    params: { id: "1" },
    redirectTo: null,
    actions: ["save"],
    load: async (event) => {
      calls.push(`load:${event.auth.tenantId}:${event.params.id}`)
      return { value: 1 }
    },
    action: async (name) => {
      calls.push(`action:${name}`)
      if (name === "fail") return { kind: "failure", status: 422, data: { error: "bad" } }
      if (name === "move") return { kind: "redirect", status: 303, location: "/next" }
      return { kind: "success", data: { saved: true } }
    },
    ...overrides,
  }
}

function module(route: ConsoleExtensionPageRoute | null): ConsoleExtensionsModule {
  return {
    page: () => route,
    endpoint: () => null,
    resolveSubjectIdentity: async () => ({ ok: false, reason: "unresolved" }),
    startupTasks: [],
  }
}

function event(path: string, method = "GET") {
  const url = new URL(path, "http://localhost")
  return { request: new Request(url.href, { method }), url }
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { resolved: await run() }
  } catch (cause) {
    return cause
  }
}

beforeEach(() => {
  state.signedIn = true
  state.tier = "enterprise"
  calls.length = 0
})

describe("extension page mount", () => {
  it("answers 404 for a path no extension claims outside the Enterprise navigation", async () => {
    const refused = await settle(() => loadExtensionPage(event("/no-such-page"), async () => module(null)))
    expect(isHttpError(refused, 404)).toBe(true)
  })

  it("renders the edition card for an Enterprise navigation path when no extension is installed", async () => {
    const refused = await settle(() => loadExtensionPage(event(NAV.href), async () => null))
    expect(isHttpError(refused, 403)).toBe(true)
    if (isHttpError(refused)) expect(refused.body).toMatchObject({ code: "license_required", featureLabel: LABEL })
  })

  it("sends an anonymous caller to sign in before anything else", async () => {
    state.signedIn = false
    const refused = await settle(() => loadExtensionPage(event(`${NAV.href}?x=1`), async () => null))
    expect(isRedirect(refused)).toBe(true)
    if (isRedirect(refused)) expect(refused.location).toBe(`/login?returnUrl=${encodeURIComponent(`${NAV.href}?x=1`)}`)
  })

  it("renders the licence card under a Community licence without loading the page", async () => {
    state.tier = "community"
    const refused = await settle(() => loadExtensionPage(event(NAV.href), async () => module(claimed())))
    expect(isHttpError(refused, 403)).toBe(true)
    if (isHttpError(refused)) expect(refused.body).toMatchObject({ code: "license_required", featureLabel: LABEL })
    expect(calls).toEqual([])
  })

  it("loads a claimed page with the caller and returns the view key and label", async () => {
    const data = await loadExtensionPage(event(NAV.href), async () => module(claimed()))
    expect(data).toEqual({ value: 1, extensionView: "probe.home", featureLabel: LABEL })
    expect(calls).toEqual([`load:${TENANT}:1`])
  })

  it("follows a redirect the extension declares, after the gates", async () => {
    const refused = await settle(() =>
      loadExtensionPage(event(NAV.href), async () => module(claimed({ redirectTo: "/elsewhere" }))),
    )
    expect(isRedirect(refused)).toBe(true)
    if (isRedirect(refused)) expect(refused.location).toBe("/elsewhere")
  })

  it("turns a server error from the extension into a page error", async () => {
    const failing = claimed({
      load: async () => {
        throw new ApiError(503, "unavailable", "unavailable")
      },
    })
    const refused = await settle(() => loadExtensionPage(event(NAV.href), async () => module(failing)))
    expect(isHttpError(refused, 503)).toBe(true)
  })
})

describe("extension form actions", () => {
  it("answers 401 to an anonymous caller", async () => {
    state.signedIn = false
    const refused = await settle(() =>
      runExtensionAction(event(`${NAV.href}?op=save`, "POST"), async () => module(claimed())),
    )
    expect(isHttpError(refused, 401)).toBe(true)
    expect(calls).toEqual([])
  })

  it("answers the licence card under a Community licence", async () => {
    state.tier = "community"
    const refused = await settle(() =>
      runExtensionAction(event(`${NAV.href}?op=save`, "POST"), async () => module(claimed())),
    )
    expect(isHttpError(refused, 403)).toBe(true)
    expect(calls).toEqual([])
  })

  it("answers the edition card when no extension is installed", async () => {
    const refused = await settle(() => runExtensionAction(event(`${NAV.href}?op=save`, "POST"), async () => null))
    expect(isHttpError(refused, 403)).toBe(true)
    if (isHttpError(refused)) expect(refused.body).toMatchObject({ requirement: "edition" })
  })

  it("dispatches on the op query parameter and settles every result kind", async () => {
    const load = async () => module(claimed())
    expect(await runExtensionAction(event(`${NAV.href}?op=save`, "POST"), load)).toEqual({ saved: true })
    const failed = await runExtensionAction(event(`${NAV.href}?op=fail`, "POST"), load)
    expect(failed).toMatchObject({ status: 422, data: { error: "bad" } })
    const moved = await settle(() => runExtensionAction(event(`${NAV.href}?op=move`, "POST"), load))
    expect(isRedirect(moved)).toBe(true)
    expect(calls).toEqual(["action:save", "action:fail", "action:move"])
  })
})
