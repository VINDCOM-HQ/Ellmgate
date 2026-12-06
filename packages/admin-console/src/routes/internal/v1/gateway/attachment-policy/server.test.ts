import { beforeEach, describe, expect, mock, test } from "bun:test"
import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import { createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const MIB = 1024 * 1024

type Row = Record<string, unknown>

const rows: Row[] = []
let serviceToken: string | undefined = SERVICE_TOKEN
const fake = createFakeDb({ policy: rows })

mock.module("#db", () => ({ db: fake.db }))
mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken }),
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(authorization?: string): Promise<Response> {
  const headers = authorization ? { authorization } : undefined
  const request = new Request("http://admin.test/internal/v1/gateway/attachment-policy", { headers })
  return Promise.resolve(GET({ request, params: {} } as unknown as GetEvent))
}

const authorised = `Bearer ${SERVICE_TOKEN}`

function policyRow(overrides: Row): Row {
  return {
    id: crypto.randomUUID(),
    tenantId: TENANT,
    type: "attachment",
    enabled: true,
    rules: [
      {
        allowAttachments: true,
        maxFileBytes: 10 * MIB,
        maxTotalBytes: 30 * MIB,
        maxFileCount: 10,
        allowedMimeTypes: [],
      },
    ],
    ...overrides,
  }
}

async function policyFrom(response: Response): Promise<GatewayPolicyApi.AttachmentPolicy> {
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  return GatewayPolicyApi.AttachmentPolicyResponse.parse(await response.json()).data
}

beforeEach(() => {
  rows.length = 0
  serviceToken = SERVICE_TOKEN
})

describe("GET /internal/v1/gateway/attachment-policy", () => {
  test("rejects a request without the gateway service token", async () => {
    const response = await callGet()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("rejects a request with the wrong service token", async () => {
    expect((await callGet("Bearer not-the-token")).status).toBe(401)
  })

  test("fails closed with 503 when no service token is configured", async () => {
    serviceToken = undefined
    expect((await callGet(authorised)).status).toBe(503)
  })

  test("returns the gateway defaults when no attachment policy is stored", async () => {
    expect(await policyFrom(await callGet(authorised))).toEqual({
      enabled: true,
      maxFileBytes: 10 * MIB,
      maxTotalBytes: 30 * MIB,
      maxFileCount: 10,
      allowedMimeTypes: [],
    })
  })

  test("returns what the stored policy says in the shape the gateway parses", async () => {
    rows.push(
      policyRow({
        rules: [
          {
            allowAttachments: false,
            maxFileBytes: 2 * MIB,
            maxTotalBytes: 3 * MIB,
            maxFileCount: 2,
            allowedMimeTypes: ["image/png", "application/pdf"],
          },
        ],
      }),
    )
    const response = await callGet(authorised)
    const raw = (await response.clone().json()) as { data: Record<string, unknown> }
    expect(Object.keys(raw.data).sort()).toEqual([
      "allowedMimeTypes",
      "enabled",
      "maxFileBytes",
      "maxFileCount",
      "maxTotalBytes",
    ])
    expect(await policyFrom(response)).toEqual({
      enabled: false,
      maxFileBytes: 2 * MIB,
      maxTotalBytes: 3 * MIB,
      maxFileCount: 2,
      allowedMimeTypes: ["image/png", "application/pdf"],
    })
  })

  test("ignores disabled policies, other policy types and another tenant's policy", async () => {
    rows.push(
      policyRow({ enabled: false, rules: [{ ...(policyRow({}).rules as Row[])[0], allowAttachments: false }] }),
      policyRow({ type: "tool", rules: [{ permission: "bash", action: "deny" }] }),
      policyRow({ tenantId: FOREIGN_TENANT, rules: [{ ...(policyRow({}).rules as Row[])[0], maxFileCount: 1 }] }),
    )
    expect(await policyFrom(await callGet(authorised))).toEqual({
      enabled: true,
      maxFileBytes: 10 * MIB,
      maxTotalBytes: 30 * MIB,
      maxFileCount: 10,
      allowedMimeTypes: [],
    })
  })

  test("applies the strictest value when several attachment policies are enabled", async () => {
    const base = (policyRow({}).rules as Row[])[0]
    rows.push(
      policyRow({ rules: [{ ...base, maxFileBytes: MIB, allowedMimeTypes: ["image/png", "text/plain"] }] }),
      policyRow({ rules: [{ ...base, maxFileCount: 3, allowedMimeTypes: ["text/plain"] }] }),
    )
    expect(await policyFrom(await callGet(authorised))).toEqual({
      enabled: true,
      maxFileBytes: MIB,
      maxTotalBytes: 30 * MIB,
      maxFileCount: 3,
      allowedMimeTypes: ["text/plain"],
    })
  })

  test("turns attachments off when a stored policy cannot be read", async () => {
    rows.push(policyRow({ rules: [{ max_file_bytes: 1024 }] }))
    expect((await policyFrom(await callGet(authorised))).enabled).toBe(false)
  })
})
