import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/alert-events/11111111-0000-4000-8000-000000000001",
  params: { id: "11111111-0000-4000-8000-000000000001" },
  malformedParams: { id: "../not-an-id" },
  cases: [
    {
      method: "PATCH",
      handler: "alerts.events.resolve",
      access: { kind: "permission", permission: "manage_observability_dashboards" },
      licenceFeature: "observabilityAlerts",
    },
  ],
})
