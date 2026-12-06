import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/alerts/11111111-0000-4000-8000-000000000001",
  params: { id: "11111111-0000-4000-8000-000000000001" },
  malformedParams: { id: "../not-an-id" },
  cases: [
    {
      method: "GET",
      handler: "alerts.rules.detail",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
    {
      method: "PATCH",
      handler: "alerts.rules.update",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
    {
      method: "DELETE",
      handler: "alerts.rules.remove",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
  ],
})
