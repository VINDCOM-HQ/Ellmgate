import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/sessions",
  cases: [
    {
      method: "GET",
      handler: "sessions.list",
      access: {
        kind: "anyPermission",
        permissions: ["view_observability_dashboards", "view_all_usage", "view_department_usage"],
      },
      licenceFeature: "sessionObservability",
    },
  ],
})
