import { beforeEach, describe, expect, mock, test } from "bun:test"
import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const SERVER_ID = "c0000000-0000-1000-8000-000000000003"

interface AuthDouble {
  tenantId: string
  userId: string
  email: string
  roles: string[]
}

let authResult: AuthDouble | Error
let permitted = true
let serversInTenant: Record<string, string[]>
const roleChecks: unknown[] = []
const listCalls: Array<{ tenantId: string; serverId: string; query: Record<string, unknown> }> = []
const audits: Array<Record<string, unknown>> = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
  requireRole: async (_request: Request, permission: unknown) => {
    roleChecks.push(permission)
    if (authResult instanceof Error) throw authResult
    if (!permitted) throw new ApiError(403, "Insufficient permissions")
    return authResult
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

mock.module("#lib/server/mcp-tool-call-capture-access.ts", () => ({
  mcpServerExistsForTenant: async (tenantId: string, serverId: string) =>
    (serversInTenant[tenantId] ?? []).includes(serverId),
}))

mock.module("#lib/server/mcp-tool-call-captures.ts", () => ({
  McpToolCallsQuery: z.strictObject({ ...Page.queryShape({ defaultLimit: 25, maxLimit: 100 }) }),
  listMcpToolCalls: async (tenantId: string, serverId: string, query: Record<string, unknown>) => {
    listCalls.push({ tenantId, serverId, query })
    return {
      data: [
        {
          id: "f0000000-0000-4000-8000-000000000006",
          occurredAt: "2026-11-28T09:30:00.000Z",
          toolName: "search",
          arguments: '{"q":"[REDACTED]"}',
          result: "one result",
        },
      ],
      nextCursor: null,
    }
  },
}))

const { GET } = await import("./+server")

async function get(options: { id?: string; query?: string } = {}): Promise<Response> {
  const id = options.id ?? SERVER_ID
  const url = `https://console.example/api/v1/mcp-servers/${id}/tool-calls${options.query ?? ""}`
  return GET({ request: new Request(url), params: { id }, url: new URL(url) } as never)
}

beforeEach(() => {
  authResult = { tenantId: TENANT, userId: "idp-user-1", email: "admin@example.com", roles: ["admins"] }
  permitted = true
  serversInTenant = { [TENANT]: [SERVER_ID] }
  roleChecks.length = 0
  listCalls.length = 0
  audits.length = 0
})

describe("GET /api/v1/mcp-servers/[id]/tool-calls", () => {
  test("401 when unauthenticated, and nothing is read", async () => {
    authResult = new ApiError(401, "Missing or invalid authentication")
    expect((await get()).status).toBe(401)
    expect(listCalls).toEqual([])
  })

  test("403 for a caller who cannot manage AI, and nothing is read", async () => {
    permitted = false
    expect((await get()).status).toBe(403)
    expect(listCalls).toEqual([])
    expect(audits).toEqual([])
  })

  test("requires manage_ai alone: read-only configuration viewers never see payloads", async () => {
    await get()
    expect(roleChecks).toEqual(["manage_ai"])
  })

  test("400 when the server id is not a UUID", async () => {
    expect((await get({ id: "..%2f" })).status).toBe(400)
    expect(listCalls).toEqual([])
  })

  test("400 for an unknown query field or an out-of-range limit", async () => {
    expect((await get({ query: "?offset=10" })).status).toBe(400)
    expect((await get({ query: "?limit=1000" })).status).toBe(400)
    expect(listCalls).toEqual([])
  })

  test("404 for another tenant's server, so a foreign id reveals nothing", async () => {
    authResult = { ...(authResult as AuthDouble), tenantId: FOREIGN_TENANT }
    const response = await get()
    expect(response.status).toBe(404)
    expect(listCalls).toEqual([])
  })

  test("reads the caller's tenant and the path server and audits the read", async () => {
    const response = await get({ query: "?limit=10" })
    expect(response.status).toBe(200)
    expect(listCalls[0]?.tenantId).toBe(TENANT)
    expect(listCalls[0]?.serverId).toBe(SERVER_ID)
    expect(listCalls[0]?.query.limit).toBe(10)
    expect(audits).toHaveLength(1)
    expect(audits[0]?.forceLog).toBe(true)
    expect(audits[0]?.details).toEqual({ operation: "mcp.server.tool_calls.read", returned: 1 })
    expect(JSON.stringify(audits)).not.toContain("one result")
  })

  test("is never cached", async () => {
    expect((await get()).headers.get("cache-control")).toBe("no-store")
  })
})
