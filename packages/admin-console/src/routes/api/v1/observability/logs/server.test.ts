import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/logs",
  cases: [
    {
      method: "GET",
      handler: "logs.query",
      access: { kind: "permission", permission: "view_operational_logs" },
      licenceFeature: "observabilityLogs",
    },
  ],
})
