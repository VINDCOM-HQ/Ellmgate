import { beforeEach, describe, expect, mock, test } from "bun:test"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"

type Row = Record<string, unknown>

let storedRow: Row | null = null
let serviceToken: string | undefined = SERVICE_TOKEN
const transactionTenants: string[] = []
const tenantResolveCalls: string[] = []

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run({
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (storedRow ? [storedRow] : []) }) }),
      }),
    })
  },
}))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    tenantResolveCalls.push("deployment")
    return TENANT
  },
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(authorization?: string): Promise<Response> {
  const headers = authorization ? { authorization } : undefined
  const request = new Request(`http://admin.test/internal/v1/gateway/language-policy`, { headers })
  return Promise.resolve(GET({ request, params: {} } as unknown as GetEvent))
}

const authorised = `Bearer ${SERVICE_TOKEN}`

beforeEach(() => {
  storedRow = null
  serviceToken = SERVICE_TOKEN
  transactionTenants.length = 0
  tenantResolveCalls.length = 0
})

describe("GET /internal/v1/gateway/language-policy", () => {
  test("rejects a request without the gateway service token", async () => {
    const response = await callGet()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(tenantResolveCalls).toEqual([])
    expect(transactionTenants).toEqual([])
  })

  test("rejects a request with the wrong service token", async () => {
    const response = await callGet("Bearer not-the-token")
    expect(response.status).toBe(401)
    expect(transactionTenants).toEqual([])
  })

  test("fails closed with 503 when no service token is configured", async () => {
    serviceToken = undefined
    const response = await callGet(authorised)
    expect(response.status).toBe(503)
    expect(transactionTenants).toEqual([])
  })

  test("returns the disabled defaults when the tenant has no policy row", async () => {
    const response = await callGet(authorised)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: LanguagePolicy.DEFAULTS })
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(transactionTenants).toEqual([TENANT])
  })

  test("returns the stored policy in the managed shape the gateway parses", async () => {
    storedRow = {
      language: "en-AU",
      spelling: "au",
      formality: "formal",
      forbiddenCharacters: ["—", 7],
      forbiddenPhrases: ["delve"],
      styleGuide: "Short sentences.",
      enabled: true,
      updatedAt: new Date("2026-10-03T00:00:00.000Z"),
    }
    const response = await callGet(authorised)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: unknown }
    expect(body.data).toEqual({
      language: "en-AU",
      spelling: "au",
      formality: "formal",
      forbiddenCharacters: ["—"],
      forbiddenPhrases: ["delve"],
      styleGuide: "Short sentences.",
      enabled: true,
    })
    expect(LanguagePolicy.Managed.safeParse(body.data).success).toBe(true)
  })

  test("omits spelling when the stored value is not a known convention", async () => {
    storedRow = {
      language: "fr-FR",
      spelling: null,
      formality: "neutral",
      forbiddenCharacters: [],
      forbiddenPhrases: [],
      styleGuide: "",
      enabled: true,
      updatedAt: null,
    }
    const body = (await (await callGet(authorised)).json()) as { data: Record<string, unknown> }
    expect("spelling" in body.data).toBe(false)
  })
})
