import { beforeEach, describe, expect, it, mock } from "bun:test"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import {
  FOREIGN_ID,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

type Row = Record<string, unknown>

const rows = new Map<string, Row>()
const transactionTenants: string[] = []

function fakeTx(tenantId: string) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const row = rows.get(tenantId)
            return row ? [row] : []
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoUpdate: async () => {
          const existing = rows.get(tenantId) ?? {}
          rows.set(tenantId, { ...existing, ...values, updatedAt: new Date("2026-10-19T00:00:00.000Z") })
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run(fakeTx(tenantId))
  },
}))

const { GET, PATCH } = await import("./+server")

function get() {
  return GET({ request: buildRequest("/api/v1/memory-policy", "GET") } as never)
}

function put(body: unknown, options: { csrf?: boolean; raw?: string } = {}) {
  return PATCH({ request: buildRequest("/api/v1/memory-policy", "PATCH", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  rows.clear()
  transactionTenants.length = 0
})

describe("GET /api/v1/memory-policy", () => {
  it("refuses a request with no session", async () => {
    harness.authMode = "unauthenticated"
    const response = await get()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
  })

  it("refuses a signed-in user who is not an administrator", async () => {
    harness.authMode = "member"
    const response = await get()
    expect(response.status).toBe(403)
    expect(harness.requiredPermissions).toEqual([["manage_ai", "view_configuration"]])
    expect(transactionTenants).toEqual([])
  })

  it("returns the defaults, with memory off, when nothing is configured", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { ...MemoryPolicy.DEFAULTS, configured: false, invalid: false, updatedAt: null },
    })
    expect(transactionTenants).toEqual([TENANT])
  })

  it("never reads another tenant's row", async () => {
    rows.set(FOREIGN_ID, {
      enabled: true,
      retentionDays: 1,
      maxFactsPerWorkspace: 1,
      disallowedHalls: [],
      digestTokens: 1,
    })
    const body = (await (await get()).json()) as { data: { enabled: boolean } }
    expect(body.data.enabled).toBe(false)
    expect(transactionTenants).toEqual([TENANT])
  })
})

describe("PATCH /api/v1/memory-policy", () => {
  it("refuses unauthenticated, non-admin and CSRF-less requests without saving or auditing", async () => {
    harness.authMode = "unauthenticated"
    expect((await put({ enabled: true })).status).toBe(401)
    harness.authMode = "member"
    expect((await put({ enabled: true })).status).toBe(403)
    harness.authMode = "admin"
    expect((await put({ enabled: true }, { csrf: false })).status).toBe(403)
    expect(transactionTenants).toEqual([])
    expect(harness.audits).toEqual([])
    expect(harness.published).toEqual([])
  })

  it.each([
    ["a negative retention", { retentionDays: -1 }],
    ["a retention above ten years", { retentionDays: 3651 }],
    ["a fractional cap", { maxFactsPerWorkspace: 2.5 }],
    ["a digest budget above 2000", { digestTokens: 2001 }],
    ["a hall with a path", { disallowedHalls: ["../etc"] }],
    ["a string flag", { enabled: "true" }],
    ["a tenant id in the body", { enabled: true, tenantId: FOREIGN_ID }],
  ])("rejects %s with 400 and saves nothing", async (_label, body) => {
    const response = await put(body)
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(rows.size).toBe(0)
    expect(harness.audits).toEqual([])
  })

  it("rejects a body that is not JSON", async () => {
    const response = await put(undefined, { raw: "{not json" })
    expect(response.status).toBe(400)
    expect(rows.size).toBe(0)
  })

  it("saves for the caller's tenant only, audits the change and tells agents", async () => {
    const response = await put({
      enabled: true,
      retentionDays: 90,
      maxFactsPerWorkspace: 500,
      disallowedHalls: ["Personal Data"],
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({
      enabled: true,
      retentionDays: 90,
      maxFactsPerWorkspace: 500,
      disallowedHalls: ["personal_data"],
      digestTokens: 200,
      configured: true,
      invalid: false,
      updatedAt: "2026-10-19T00:00:00.000Z",
    })
    expect([...rows.keys()]).toEqual([TENANT])
    expect(harness.published).toEqual([{ tenantId: TENANT, source: "memory-policy" }])
    expect(harness.audits).toHaveLength(1)
    expect(harness.audits[0]?.details).toEqual({
      section: "memory-policy",
      before: MemoryPolicy.DEFAULTS,
      after: {
        enabled: true,
        retentionDays: 90,
        maxFactsPerWorkspace: 500,
        disallowedHalls: ["personal_data"],
        digestTokens: 200,
      },
      changed: ["enabled", "retentionDays", "maxFactsPerWorkspace", "disallowedHalls"],
    })
  })

  it("reports a corrupt stored policy and refuses a partial save of it", async () => {
    rows.set(TENANT, {
      enabled: true,
      retentionDays: -1,
      maxFactsPerWorkspace: 0,
      disallowedHalls: "personal",
      digestTokens: 200,
      updatedAt: null,
    })
    const view = (await (await get()).json()) as { data: Record<string, unknown> }
    expect(view.data.invalid).toBe(true)
    expect(view.data.enabled).toBe(false)
    const partial = await put({ enabled: true })
    expect(partial.status).toBe(409)
    expect(harness.audits).toEqual([])
    const full = await put({ ...MemoryPolicy.DEFAULTS, enabled: true })
    expect(full.status).toBe(200)
    const body = (await full.json()) as { data: Record<string, unknown> }
    expect(body.data.invalid).toBe(false)
    expect(body.data.enabled).toBe(true)
  })

  it("keeps fields that were not sent", async () => {
    await put({ enabled: true, retentionDays: 30 })
    const response = await put({ digestTokens: 400 })
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data.enabled).toBe(true)
    expect(body.data.retentionDays).toBe(30)
    expect(body.data.digestTokens).toBe(400)
  })
})
