import type {
  ConsoleExtensionPageRoute,
  ConsoleExtensionsModule,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { License } from "@vindcom/platform-core/schemas/license"
import { buildFeatureAccessMap } from "@vindcom/platform-core/schemas/license-access"
import type { EffectiveLicenseContext } from "#lib/server/license-features.ts"

export const GATE_TENANT = "c0000000-0000-4000-8000-0000000000c1"

export type PageGate =
  | { readonly kind: "page"; readonly module: string; readonly anonymous?: "soft-denied" }
  | { readonly kind: "mount"; readonly module: string }
  | { readonly kind: "client"; readonly module: string; readonly page: string }

export type ApiGate =
  | { readonly kind: "handler"; readonly module: string; readonly path: string }
  | { readonly kind: "mount-action"; readonly path: string }

export type EnterpriseNavGate = {
  readonly href: string
  readonly feature: License.FeatureFlagKey
  readonly featureLabel: string
  readonly page: PageGate
  readonly api: ApiGate
}

export type EnterpriseDeepLinkGate = {
  readonly route: string
  readonly feature: License.FeatureFlagKey
  readonly page: PageGate
}

export const EXTENSION_MOUNT: PageGate = { kind: "mount", module: "[...enterprisePath]/+page.server.ts" }

function navFeatureOf(href: string): License.FeatureFlagKey {
  const route = License.enterpriseNavRouteFor(href.split("?")[0] ?? href)
  if (route === null) throw new Error(`${href} is not an Enterprise navigation route`)
  return route.feature
}

function mountedGate(href: string): EnterpriseNavGate {
  const feature = navFeatureOf(href)
  return {
    href,
    feature,
    featureLabel: License.featureLabelOf(feature),
    page: EXTENSION_MOUNT,
    api: { kind: "mount-action", path: href.split("?")[0] ?? href },
  }
}

function mountedDeepLink(route: string): EnterpriseDeepLinkGate {
  return { route, feature: navFeatureOf(route), page: EXTENSION_MOUNT }
}

export const EXTENSION_ACTION = "probe"

function claimedRoute(feature: License.FeatureFlagKey): ConsoleExtensionPageRoute {
  return {
    feature,
    label: License.featureLabelOf(feature),
    view: "probe",
    params: {},
    redirectTo: null,
    actions: [EXTENSION_ACTION],
    load: async () => ({ probe: true }),
    action: async () => ({ kind: "success", data: { probe: true } }),
  }
}

export function navClaimingExtensions(): ConsoleExtensionsModule {
  return {
    page: (url) => {
      const route = License.enterpriseNavRouteFor(url.pathname)
      return route === null ? null : claimedRoute(route.feature)
    },
    endpoint: () => null,
    resolveSubjectIdentity: async () => ({ ok: false, reason: "unresolved" }),
    startupTasks: [],
  }
}

function serverPage(route: string): PageGate {
  return { kind: "page", module: `${route}/+page.server.ts` }
}

function api(route: string): ApiGate {
  return { kind: "handler", module: `api/v1/${route}/+server.ts`, path: `/api/v1/${route}` }
}

export const ENTERPRISE_NAV_GATES: readonly EnterpriseNavGate[] = [
  {
    href: "/identity-provider",
    feature: "oidcSso",
    featureLabel: "Identity Provider (single sign-on)",
    page: { kind: "client", module: "identity-provider/+page.server.ts", page: "identity-provider/+page.svelte" },
    api: api("identity-provider"),
  },
  {
    href: "/bot-hosts",
    feature: "botHosts",
    featureLabel: "Bot hosts",
    page: serverPage("bot-hosts"),
    api: api("bot-hosts"),
  },
  {
    href: "/account/connections",
    feature: "botHosts",
    featureLabel: "Connected accounts",
    page: serverPage("account/connections"),
    api: api("me/discord-link"),
  },
  {
    href: "/security",
    feature: "basicSecretScanning",
    featureLabel: "Security policies",
    page: serverPage("security"),
    api: api("security-config"),
  },
  {
    href: "/advisor",
    feature: "advisor",
    featureLabel: "Advisor",
    page: serverPage("advisor"),
    api: api("advisor-config"),
  },
  {
    href: "/gateway-ops",
    feature: "gatewayRequestLog",
    featureLabel: "Gateway Ops",
    page: { kind: "page", module: "gateway-ops/+page.server.ts", anonymous: "soft-denied" },
    api: api("gateway-ops/request-log-summary"),
  },
  {
    href: "/observability/sessions",
    feature: "sessionObservability",
    featureLabel: "Session Activity",
    page: serverPage("observability/sessions"),
    api: api("observability/sessions"),
  },
  {
    href: "/observability/explore",
    feature: "observabilityExplore",
    featureLabel: "Explore",
    page: serverPage("observability/explore"),
    api: api("observability/explorations"),
  },
  {
    href: "/audit-trail",
    feature: "auditTrail",
    featureLabel: "Audit Trail",
    page: serverPage("audit-trail"),
    api: api("audit-trail/gaps"),
  },
  {
    href: "/observability/logs",
    feature: "observabilityLogs",
    featureLabel: "Service Logs",
    page: serverPage("observability/logs"),
    api: api("observability/logs"),
  },
  {
    href: "/observability/alerts",
    feature: "observabilityAlerts",
    featureLabel: "Alerts",
    page: serverPage("observability/alerts"),
    api: api("observability/alerts"),
  },
  mountedGate("/wiki/overview"),
  mountedGate("/wiki"),
  mountedGate("/wiki/graph"),
  mountedGate("/wiki/source-compiler"),
  mountedGate("/wiki/review"),
  mountedGate("/wiki/audit"),
  mountedGate("/wiki/activity"),
  mountedGate("/wiki/policy?view=people"),
  mountedGate("/wiki/policy?view=departments"),
  mountedGate("/wiki/policy?view=scopes"),
  mountedGate("/wiki/policy?view=governance"),
  mountedGate("/wiki/policy?view=advanced"),
  mountedGate("/wiki/policy?view=history"),
  mountedGate("/wiki/operations/runtime"),
  mountedGate("/wiki/operations/retrieval"),
  mountedGate("/wiki/operations/librarian"),
  mountedGate("/wiki/operations/sessions"),
  {
    href: "/evals",
    feature: "evaluations",
    featureLabel: "Evaluations",
    page: serverPage("evals"),
    api: api("evals/suites"),
  },
  {
    href: "/shadow-ai",
    feature: "shadowAi",
    featureLabel: "Shadow AI discovery",
    page: serverPage("shadow-ai"),
    api: api("shadow-ai-summary"),
  },
]

export const ENTERPRISE_DEEP_LINK_GATES: readonly EnterpriseDeepLinkGate[] = [
  {
    route: "/observability/sessions/[sessionId]",
    feature: "sessionObservability",
    page: serverPage("observability/sessions/[sessionId]"),
  },
  {
    route: "/observability/traces/[traceId]",
    feature: "siemExport",
    page: serverPage("observability/traces/[traceId]"),
  },
  { route: "/evals/runs/[id]", feature: "evaluations", page: serverPage("evals/runs/[id]") },
  { route: "/account/discord-callback", feature: "botHosts", page: serverPage("account/discord-callback") },
  mountedDeepLink("/wiki/page/[page]"),
  mountedDeepLink("/wiki/source-compiler/intake"),
  mountedDeepLink("/wiki/operations/lab"),
]

export const STORED_ENTERPRISE_FLAGS: License.Features = Object.fromEntries(
  License.ENTERPRISE_TIER_LOCKED_FEATURES.map((key) => [key, true]),
)

export function communityLicenceContext(): EffectiveLicenseContext {
  const features = License.featuresForTier("community", STORED_ENTERPRISE_FLAGS)
  const base = {
    tier: "community" as const,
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

export function isEnterpriseOnlyFeature(feature: License.FeatureFlagKey): boolean {
  return License.FEATURE_CATALOG.some((entry) => entry.key === feature && entry.minTier === "enterprise")
}
