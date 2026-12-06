import {
  describeObservabilityRoute,
  installObservabilityRouteMocks,
} from "#lib/server/observability-route.test-support.ts"

installObservabilityRouteMocks()

const route = await import("./+server")

describeObservabilityRoute({
  route,
  path: "/api/v1/observability/sessions/11111111-0000-4000-8000-000000000001/messages",
  params: { sessionId: "11111111-0000-4000-8000-000000000001" },
  malformedParams: { sessionId: "../not-an-id" },
  cases: [
    {
      method: "GET",
      handler: "sessions.messages",
      access: { kind: "permission", permission: "view_observability_content" },
      licenceFeature: "sessionObservability",
    },
  ],
})
