import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/explorations",
  cases: [
    {
      method: "GET",
      handler: "explore.search",
      access: { kind: "anyPermission", permissions: ["view_observability_dashboards", "view_operational_logs"] },
      licenceFeature: "observabilityExplore",
    },
  ],
})
