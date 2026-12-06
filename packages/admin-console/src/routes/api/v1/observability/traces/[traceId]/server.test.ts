import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/traces/4bf92f3577b34da6a3ce929d0e0e4736",
  params: { traceId: "4bf92f3577b34da6a3ce929d0e0e4736" },
  malformedParams: { traceId: "../not-an-id" },
  cases: [
    {
      method: "GET",
      handler: "traces.detail",
      access: { kind: "anyPermission", permissions: ["view_observability_dashboards", "view_operational_logs"] },
      licenceFeature: "siemExport",
    },
  ],
})
