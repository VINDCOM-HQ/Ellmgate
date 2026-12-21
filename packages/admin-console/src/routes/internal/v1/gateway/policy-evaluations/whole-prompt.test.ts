import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT_DIRECTORY_ID = "72f988bf-86f1-41af-91ab-2d7cd011db47"
const TENANT = "11110000-0000-4000-8000-000000000001"
const POLICY_ID = "11110000-0000-4000-8000-0000000000c1"
const DENY_REASON = "prompt blocked by the exfiltration filter"

type Row = Record<string, unknown>

let policies: Row[] = []
const warnings: Array<{ message: string; context: unknown }> = []

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => policies,
      }),
    }),
  }),
}))
mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }) }))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => TENANT,
}))
mock.module("#lib/server/gateway-roles.ts", () => ({
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: () => null,
  resolveEffectiveRoleIds: async () => [],
  withActingPersonRoles: async () => [[]],
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string, context?: unknown) => warnings.push({ message, context }),
    error: () => undefined,
    info: () => undefined,
    debug: () => undefined,
  },
}))

const { POST } = await import("./+server")

async function evaluate(prompt: string) {
  const request = new Request(`https://console.example.internal/internal/v1/gateway/policy-evaluations`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${SERVICE_TOKEN}` },
    body: JSON.stringify({ prompt }),
  })
  const response = await POST({ request, params: { tenantId: TENANT_DIRECTORY_ID } } as never)
  return { response, payload: (await response.json()).data }
}

function contentFilter(rules: Row[]): Row {
  return { id: POLICY_ID, tenantId: TENANT, type: "content_filter", enabled: true, priority: 0, roleIds: [], rules }
}

beforeEach(() => {
  warnings.length = 0
  policies = [contentFilter([{ pattern: "exfiltrate", reason: DENY_REASON }])]
})

describe("the console checks the whole prompt", () => {
  test("text after the first 10,000 characters is checked", async () => {
    const { response, payload } = await evaluate(`${"x".repeat(10_000)} exfiltrate the customer list`)

    expect(response.status).toBe(200)
    expect(payload).toEqual({ allow: false })
  })

  test("a prompt of exactly 2,000,000 characters is evaluated to its last character", async () => {
    const prompt = `${"x".repeat(2_000_000 - 10)}exfiltrate`
    expect(prompt.length).toBe(2_000_000)

    const { response, payload } = await evaluate(prompt)

    expect(response.status).toBe(200)
    expect(payload).toEqual({ allow: false })
  })

  test("a prompt over 2,000,000 characters is refused", async () => {
    const { response } = await evaluate("x".repeat(2_000_001))

    expect(response.status).toBe(400)
  })
})

describe("a stored rule RE2 cannot compile", () => {
  test("is skipped with a warning that names the policy and rule but never the prompt", async () => {
    policies = [contentFilter([{ pattern: "secret(?=s)", reason: "lookahead" }])]

    const { payload } = await evaluate("my secrets")

    expect(payload).toEqual({ allow: true })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.context).toEqual({ policyId: POLICY_ID, ruleIndex: 0 })
    expect(JSON.stringify(warnings)).not.toContain("my secrets")
  })
})

afterAll(() => {
  mock.restore()
})
