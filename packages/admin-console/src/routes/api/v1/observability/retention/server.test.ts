import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/retention",
  cases: [
    { method: "GET", handler: "retentionPolicy.get", access: { kind: "admin" }, licenceFeature: "siemExport" },
    { method: "PATCH", handler: "retentionPolicy.save", access: { kind: "admin" }, licenceFeature: "siemExport" },
  ],
})
