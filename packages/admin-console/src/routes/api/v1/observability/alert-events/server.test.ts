import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/alert-events",
  cases: [
    {
      method: "GET",
      handler: "alerts.events.list",
      access: { kind: "anyPermission", permissions: ["view_observability_dashboards", "view_operational_logs"] },
      licenceFeature: "observabilityAlerts",
    },
  ],
})
