import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/alert-evaluations",
  cases: [
    {
      method: "POST",
      handler: "alerts.evaluate",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
  ],
})
