import { beforeEach, describe, expect, it } from "bun:test"
import { HOME_TENANT_ID, adminPrincipal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../test/helpers/console-route-mocks"
import {
  SAMPLE_UUID,
  loadHandlers,
  sweepEvent,
  sweptRoute,
  ROUTES_ROOT,
  type RouteMethod,
} from "../../../../test/helpers/route-sweep"

const { access } = installConsoleRouteMocks({
  department: [{ id: SAMPLE_UUID, tenantId: HOME_TENANT_ID, name: "Finance", code: "FIN", status: "active" }],
  role: [{ id: SAMPLE_UUID, tenantId: HOME_TENANT_ID, name: "Builders" }],
})

const WEATHER_MANIFEST = {
  apiVersion: "ellmgate.plugin/v1",
  name: "weather",
  description: "Weather",
  tools: [
    {
      name: "current",
      description: "Current weather",
      request: { method: "GET", url: "https://weather.example/current" },
    },
  ],
}

interface BodyCase {
  readonly method: RouteMethod
  readonly route: string
  readonly body: Record<string, unknown>
}

const CASES: readonly BodyCase[] = [
  { method: "PATCH", route: "advisor-config", body: { enabled: true } },
  { method: "POST", route: "commands", body: { name: "review", template: "Review the change" } },
  { method: "PATCH", route: "commands/[id]", body: { name: "review" } },
  { method: "PUT", route: "config-lists/[configKey]", body: { entries: [] } },
  { method: "POST", route: "config-packs/previews", body: { yaml: "version: 1" } },
  { method: "POST", route: "declarative-plugins", body: { name: "weather", manifest: WEATHER_MANIFEST } },
  { method: "PATCH", route: "declarative-plugins/[id]", body: { description: "Weather lookups" } },
  { method: "POST", route: "departments", body: { name: "Finance", code: "FIN", costCentre: "CC100" } },
  { method: "PATCH", route: "departments/[id]", body: { name: "Finance" } },
  { method: "POST", route: "department-idp-rules", body: { departmentId: SAMPLE_UUID, idpGroupId: "finance" } },
  { method: "POST", route: "enrollments", body: { tokenClass: "link", label: "Laptop" } },
  { method: "PATCH", route: "enrollment-activations/[id]/user-key-cap", body: { cap: null } },
  { method: "POST", route: "user-key-revocations", body: { scope: "user", userId: SAMPLE_UUID } },
  { method: "POST", route: "user-keys/[id]/revocation", body: { block: true } },
  { method: "PATCH", route: "language-policy", body: { enabled: true } },
  { method: "POST", route: "identity-provider/connection-tests", body: { provider: "entra", adminClientId: "admin" } },
  { method: "POST", route: "integration-access-keys", body: { label: "Build agent", roleIds: [SAMPLE_UUID] } },
  { method: "PATCH", route: "integration-access-keys/[id]", body: { label: "Build agent" } },
  { method: "POST", route: "integration-access-keys/[id]/rotations", body: { overlapSeconds: 0 } },
]

async function call(testCase: BodyCase, body: string): Promise<Response> {
  const route = sweptRoute(`${ROUTES_ROOT}/api/v1/${testCase.route}/+server.ts`)
  const handlers = await loadHandlers(route)
  const handler = handlers.find(([method]) => method === testCase.method)?.[1]
  if (!handler) throw new Error(`${testCase.method} ${testCase.route} has no handler`)
  return handler(sweepEvent(route, testCase.method, { body }))
}

beforeEach(() => {
  access.signIn(adminPrincipal())
})

describe("console route bodies a to l are validated strictly", () => {
  it.each(CASES.map((testCase) => [`${testCase.method} /api/v1/${testCase.route}`, testCase] as const))(
    "%s rejects a body that is not JSON with 400",
    async (_label, testCase) => {
      expect((await call(testCase, "{")).status).toBe(400)
    },
  )

  it.each(CASES.map((testCase) => [`${testCase.method} /api/v1/${testCase.route}`, testCase] as const))(
    "%s accepts the minimal body past validation",
    async (_label, testCase) => {
      expect((await call(testCase, JSON.stringify(testCase.body))).status).not.toBe(400)
    },
  )

  it.each(CASES.map((testCase) => [`${testCase.method} /api/v1/${testCase.route}`, testCase] as const))(
    "%s rejects an unknown field with 400",
    async (_label, testCase) => {
      const response = await call(testCase, JSON.stringify({ ...testCase.body, unexpectedField: true }))
      expect(response.status).toBe(400)
    },
  )
})
