import { beforeEach, describe, expect, mock, test } from "bun:test"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const manifest = JSON.parse(
  await Bun.file(new URL("../../../../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
) as { version: string; sha256: string }
const categoryPack = { version: manifest.version, sha256: manifest.sha256 }

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"

type Row = Record<string, unknown>

let storedRow: Row | null = null
const transactionTenants: string[] = []
const tenantResolveCalls: string[] = []

let threatFeedLicensed = false
let threatFeedStateFails = false
const activeThreatFeedPack = { sha256: "f".repeat(64), entryCount: 12, updatedAt: "2026-09-28T00:00:00.000Z" }

mock.module("#lib/server/web-threat-feeds/runtime.ts", () => ({
  threatFeedsLicensed: async () => threatFeedLicensed,
  threatFeedPackRef: async (_tenantId: string, licensed: boolean) => {
    if (threatFeedStateFails) throw new ApiError(503, "Web threat feed state is temporarily unavailable")
    return licensed ? activeThreatFeedPack : null
  },
}))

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
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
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
  const request = new Request(`http://admin.test/internal/v1/gateway/web-access-policy`, { headers })
  return Promise.resolve(GET({ request, params: {} } as unknown as GetEvent))
}

const authorised = `Bearer ${SERVICE_TOKEN}`

beforeEach(() => {
  threatFeedLicensed = false
  threatFeedStateFails = false
  storedRow = null
  transactionTenants.length = 0
  tenantResolveCalls.length = 0
})

describe("GET /internal/v1/gateway/web-access-policy", () => {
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

  test("answers 503 so the gateway fails closed when the threat feed state cannot be read", async () => {
    threatFeedLicensed = true
    threatFeedStateFails = true
    const response = await callGet(authorised)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toMatchObject({
      error: { message: "Web threat feed state is temporarily unavailable" },
    })
  })

  test("returns the unconfigured default when the tenant has no policy row", async () => {
    const response = await callGet(authorised)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: WebSearchPolicy.Managed }
    expect(body).toEqual({
      data: {
        mode: "blocklist",
        blockedDomains: [],
        allowedDomains: [],
        blockedCategories: [],
        categoryPack,
        threatFeedPack: null,
        enabled: true,
        enforcement: "enforce",
        recordSearchTerms: false,
        allowLocalServices: true,
      },
    })
    expect(tenantResolveCalls).toEqual(["deployment"])
    expect(transactionTenants).toEqual([TENANT])
  })

  test("returns the managed policy shape with categories by id and custom blocked domains only", async () => {
    storedRow = {
      mode: "allowlist",
      blockedDomains: ["Example.com"],
      blockedCategories: ["social-media"],
      allowedDomains: ["www.docs.rs"],
      enabled: true,
      enforcement: "observe",
      recordSearchTerms: true,
      allowLocalServices: false,
    }
    const response = await callGet(authorised)
    expect(response.status).toBe(200)
    const { data } = (await response.json()) as { data: WebSearchPolicy.Managed }
    expect(Object.keys(data).sort()).toEqual(
      [
        "allowLocalServices",
        "allowedDomains",
        "blockedCategories",
        "blockedDomains",
        "categoryPack",
        "enabled",
        "enforcement",
        "mode",
        "recordSearchTerms",
        "threatFeedPack",
      ].sort(),
    )
    expect(data.enforcement).toBe("observe")
    expect(data.recordSearchTerms).toBe(true)
    expect(data.allowLocalServices).toBe(false)
    expect(data.mode).toBe("allowlist")
    expect(data.enabled).toBe(true)
    expect(data.allowedDomains).toEqual(["www.docs.rs"])
    expect(data.blockedDomains).toEqual(["example.com"])
    expect(data.blockedCategories).toEqual(["social-media"])
    expect(data.categoryPack).toEqual(categoryPack)
    expect(data.threatFeedPack).toBeNull()
  })

  test("reads only the resolved tenant's policy", async () => {
    await callGet(authorised)
    expect(transactionTenants).toEqual([TENANT])
  })
})
