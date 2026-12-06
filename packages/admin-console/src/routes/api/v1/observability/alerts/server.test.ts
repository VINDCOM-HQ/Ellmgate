import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/alerts",
  cases: [
    {
      method: "GET",
      handler: "alerts.rules.list",
      access: { kind: "anyPermission", permissions: ["view_observability_dashboards", "view_operational_logs"] },
      licenceFeature: "observabilityAlerts",
    },
    {
      method: "POST",
      handler: "alerts.rules.create",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
  ],
})
