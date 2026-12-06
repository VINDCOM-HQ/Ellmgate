import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import { License } from "@vindcom/platform-core/schemas/license"
import { featureAccessMessage, findNavRouteFeature } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import type { Component } from "svelte"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../test-support/svelte-ssr.ts"
import {
  ENTERPRISE_DEEP_LINK_GATES,
  ENTERPRISE_NAV_GATES,
  GATE_TENANT,
  communityLicenceContext,
  isEnterpriseOnlyFeature,
  type PageGate,
} from "./enterprise-nav-gates.test-fixture.ts"

import * as actualAuth from "#lib/server/auth.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import { ApiError } from "#lib/server/api-utils.ts"

registerSvelteSsr()

const ROUTES_DIR = join(import.meta.dir, "..", "routes")

const community = communityLicenceContext()

const ADMIN_FLAGS: Readonly<Record<string, boolean>> = { ...GLOBAL_ADMINISTRATOR_PERMISSIONS }

const state: { anonymous: boolean; hiveMindLoads: number; flags: Readonly<Record<string, boolean>> } = {
  anonymous: false,
  hiveMindLoads: 0,
  flags: ADMIN_FLAGS,
}

function authorize() {
  if (state.anonymous) throw new ApiError(401, "Authentication required")
  return { tenantId: GATE_TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
}

function authorizeAnyOf(permissions: readonly string[]) {
  const auth = authorize()
  if (state.flags.admin === true || permissions.some((permission) => state.flags[permission] === true)) return auth
  throw new ApiError(403, "Insufficient permissions")
}

async function requireCommunityFeature(_tenantId: string, feature: License.FeatureFlagKey) {
  const message = featureAccessMessage(actualLicenseFeatures.getFeatureAccess(community, feature))
  if (message) throw licenseFeatureRequired(message, feature)
  return community
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => authorize(),
  requireRole: async (_request: Request, permission: string) => authorizeAnyOf([permission]),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) => authorizeAnyOf(permissions),
  requirePermission: async (_request: Request, permission: string) => authorizeAnyOf([permission]),
  getMergedPermissionFlags: async () => state.flags,
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicenseFeatures,
  getEffectiveLicenseContext: async () => community,
  requireLicenseFeature: requireCommunityFeature,
  requireEnterpriseFeature: requireCommunityFeature,
}))

mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { isSaved: async () => false },
}))

mock.module("#lib/server/enterprise/loaders/hivemind-console.ts", () => ({
  loadHiveMindConsole: async () => {
    state.hiveMindLoads += 1
    return { courier: { isConfigured: () => false } }
  },
}))

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/identity-provider"),
}

mock.module("$app/state", () => ({ page: appPage }))

mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))

mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))

const { enterpriseErrorView } = await import("#lib/enterprise-ui/error-view.ts")
const { canViewSidebarNavItem, enterpriseFeatureAccessForHref, isNavItemLicensed, sidebarNav } = await import(
  "#lib/sidebar-nav.ts"
)

type GateEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
  readonly cookies: { get: () => string | undefined }
  parent(): Promise<Record<string, unknown>>
}

type Loader = (event: GateEvent) => unknown

function isLoader(value: unknown): value is Loader {
  return typeof value === "function"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isComponent(value: unknown): value is Component {
  return typeof value === "function"
}

async function loaderOf(module: string): Promise<Loader> {
  const imported: unknown = await import(pathToFileURL(join(ROUTES_DIR, module)).href)
  const load = isRecord(imported) ? imported.load : undefined
  if (!isLoader(load)) throw new Error(`${module} has no load function`)
  return load
}

function gateEvent(href: string): GateEvent {
  const url = new URL(href, "http://localhost")
  return {
    request: new Request(url),
    url,
    params: { page: "start", traceId: "trace-1", sessionId: "session-1", id: "run-1", candidateId: "candidate-1" },
    cookies: { get: () => undefined },
    parent: async () => ({}),
  }
}

async function outcome(gate: PageGate, href: string): Promise<unknown> {
  const load = await loaderOf(gate.module)
  try {
    return { resolved: await load(gateEvent(href)) }
  } catch (cause) {
    return cause
  }
}

function navItemFeature(item: (typeof sidebarNav)[number]): License.FeatureFlagKey | null {
  return findNavRouteFeature(item.href) ?? item.hideUnlessLicensed ?? null
}

function enterpriseNavItems() {
  return sidebarNav.filter((item) => {
    const feature = navItemFeature(item)
    return feature !== null && isEnterpriseOnlyFeature(feature)
  })
}

function gateFor(href: string) {
  return ENTERPRISE_NAV_GATES.find((gate) => gate.href === href)
}

beforeEach(() => {
  state.anonymous = false
  state.hiveMindLoads = 0
  state.flags = ADMIN_FLAGS
})

describe("Community licence never carries Enterprise flags", () => {
  it("drops every stored Enterprise flag and locks every Enterprise feature", () => {
    const enterpriseFeatures = License.FEATURE_CATALOG.filter((entry) => entry.minTier === "enterprise")
    expect(enterpriseFeatures.length).toBeGreaterThan(0)
    for (const entry of enterpriseFeatures) {
      expect(License.hasFeature(community.features, entry.key)).toBe(false)
      expect(community.featureAccess[entry.key]).toBe("needs_enterprise")
    }
    expect(community.featureAccess.consoleAssistant).toBe("available")
  })
})

describe("Enterprise navigation entries", () => {
  it("lists every Enterprise sidebar entry in the gate table, and nothing else", () => {
    expect(
      enterpriseNavItems()
        .map((item) => item.href)
        .sort(),
    ).toEqual(ENTERPRISE_NAV_GATES.map((gate) => gate.href).sort())
  })

  it("keeps Community sidebar entries unlocked under a Community licence", () => {
    const communityItems = sidebarNav.filter((item) => gateFor(item.href) === undefined)
    for (const item of communityItems) {
      const access = enterpriseFeatureAccessForHref(community.featureAccess, item.href)
      expect({ href: item.href, access: access ?? "available" }).toEqual({ href: item.href, access: "available" })
    }
  })

  for (const gate of ENTERPRISE_NAV_GATES) {
    describe(gate.href, () => {
      it(`maps to the ${gate.feature} licence feature`, () => {
        const item = sidebarNav.find((entry) => entry.href === gate.href)
        expect(item ? navItemFeature(item) : null).toBe(gate.feature)
        expect(isEnterpriseOnlyFeature(gate.feature)).toBe(true)
      })

      it("shows the sidebar lock, or stays hidden when the entry is hidden unless licensed", () => {
        const item = sidebarNav.find((entry) => entry.href === gate.href)
        expect(item).toBeDefined()
        if (!item) return
        if (item.hideUnlessLicensed !== undefined) {
          expect(isNavItemLicensed(item, community.featureAccess)).toBe(false)
          return
        }
        expect(enterpriseFeatureAccessForHref(community.featureAccess, gate.href)).toBe("needs_enterprise")
      })

      it("has its gate module on disk", () => {
        expect(existsSync(join(ROUTES_DIR, gate.page.module))).toBe(true)
      })
    })
  }
})

function expectLicenceCard(refused: unknown, featureLabel: string | null): void {
  expect(isHttpError(refused, 403)).toBe(true)
  if (!isHttpError(refused)) return
  expect(refused.body.code).toBe("license_required")
  const view = enterpriseErrorView(403, refused.body)
  expect(view?.kind).toBe("licence")
  if (view?.kind !== "licence") return
  expect(view.access).toBe("needs_enterprise")
  if (featureLabel !== null) expect(view.featureLabel).toBe(featureLabel)
}

function expectAnonymousRefusal(gate: PageGate, refused: unknown): void {
  if (gate.kind === "layout") {
    expect(isRedirect(refused)).toBe(true)
    if (isRedirect(refused)) expect(refused.location.startsWith("/login?returnUrl=")).toBe(true)
    return
  }
  if (gate.kind === "page" && gate.anonymous === "soft-denied") {
    const resolved = isRecord(refused) && isRecord(refused.resolved) ? refused.resolved : null
    const aggregate = resolved && isRecord(resolved.aggregate) ? resolved.aggregate : null
    expect(aggregate?.status).toBe("denied_or_invalid_scope")
    expect(aggregate?.summary).toBeUndefined()
    return
  }
  expect(isHttpError(refused, 401)).toBe(true)
}

describe("Enterprise page loads under a Community licence", () => {
  for (const gate of ENTERPRISE_NAV_GATES.filter((entry) => entry.page.kind !== "client")) {
    it(`${gate.href} renders the canonical licence card`, async () => {
      expectLicenceCard(await outcome(gate.page, gate.href), gate.featureLabel)
    })

    it(`${gate.href} refuses an anonymous caller before the licence`, async () => {
      state.anonymous = true
      expectAnonymousRefusal(gate.page, await outcome(gate.page, gate.href))
    })
  }

  for (const link of ENTERPRISE_DEEP_LINK_GATES) {
    it(`deep link ${link.route} renders the canonical licence card`, async () => {
      expect(isEnterpriseOnlyFeature(link.feature)).toBe(true)
      expectLicenceCard(await outcome(link.page, link.route.replaceAll(/\[[^\]]+\]/g, "x")), null)
    })

    it(`deep link ${link.route} refuses an anonymous caller`, async () => {
      state.anonymous = true
      expect(isHttpError(await outcome(link.page, link.route), 401)).toBe(true)
    })
  }
})

describe("Enterprise pages gated in the page component", () => {
  for (const gate of ENTERPRISE_NAV_GATES) {
    if (gate.page.kind !== "client") continue
    const clientGate = gate.page

    it(`${gate.href} server load returns no feature data under a Community licence`, async () => {
      const result = await outcome(clientGate, gate.href)
      expect(isRecord(result) ? result.resolved : null).toEqual({ identityProviderSaved: false })
    })

    it(`${gate.href} renders the licence card, not the feature, under a Community licence`, async () => {
      const component: unknown = await import(pathToFileURL(join(ROUTES_DIR, clientGate.page)).href)
      const Page = isRecord(component) ? component.default : undefined
      expect(isComponent(Page)).toBe(true)
      if (!isComponent(Page)) return
      const lockedText = featureAccessMessage("needs_enterprise") ?? ""
      appPage.data = { licenseFeatureAccess: community.featureAccess, identityProviderSaved: false }
      const locked = render(Page).body
      expect(locked).toContain(gate.featureLabel)
      expect(locked).toContain(lockedText)
      appPage.data = { licenseFeatureAccess: { ...community.featureAccess, [gate.feature]: "available" } }
      expect(render(Page).body).not.toContain(lockedText)
    })
  }
})

function sidebarPermissionProfiles(): readonly Readonly<Record<string, boolean>>[] {
  const names = new Set(
    sidebarNav.flatMap((item) => [...(item.permission ? [item.permission] : []), ...(item.anyOfPermissions ?? [])]),
  )
  return [{}, ...[...names].filter((name) => name !== "admin").map((name) => ({ [name]: true }))]
}

function profileName(flags: Readonly<Record<string, boolean>>): string {
  return Object.keys(flags).join(",") || "no permissions"
}

describe("Enterprise menu entries a non-admin can see", () => {
  const serverGates = ENTERPRISE_NAV_GATES.filter((gate) => gate.page.kind !== "client")

  for (const flags of sidebarPermissionProfiles()) {
    it(`lead to the licence card, never a permission refusal, for ${profileName(flags)}`, async () => {
      state.flags = flags
      const visible = serverGates.filter((gate) => {
        const item = sidebarNav.find((entry) => entry.href === gate.href)
        return item !== undefined && canViewSidebarNavItem(item, flags)
      })
      for (const gate of visible) {
        const refused = await outcome(gate.page, gate.href)
        const body = isHttpError(refused) ? refused.body : null
        expect({ href: gate.href, code: body?.code }).toEqual({ href: gate.href, code: "license_required" })
        expectLicenceCard(refused, gate.featureLabel)
      }
    })
  }

  it("hides the admin-only Enterprise entries from a user without the admin permission", () => {
    for (const href of ["/security", "/advisor", "/shadow-ai", "/bot-hosts", "/evals", "/identity-provider"]) {
      const item = sidebarNav.find((entry) => entry.href === href)
      expect({ href, visible: item ? canViewSidebarNavItem(item, {}) : null }).toEqual({ href, visible: false })
    }
  })
})
