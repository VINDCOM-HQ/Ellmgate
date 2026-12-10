import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const ROW = "c1000000-0000-4000-8000-000000000001"

const ENTRY = {
  id: "custom.mcp.acme.internal-tools",
  name: "Acme internal tools",
  vendor: "Acme",
  source: "mcp_server",
  match: { npm: ["@acme/internal-tools-mcp"] },
}

let authMode: "admin" | "viewer" | "member" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
let createFailure: ApiError | null = null
const roles: unknown[] = []
const created: Array<Record<string, unknown>> = []
const audits: Array<Record<string, unknown> | undefined> = []

const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, role: unknown) => {
    roles.push(role)
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Insufficient permissions")
    if (authMode === "viewer" && role === "manage_security") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => CONSOLE_USER }))
import * as actualAudit from "#lib/server/audit.ts"
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (feature !== "shadowAi" || !licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      listCatalogueEntries: async () => [
        { id: ROW, entry: ENTRY, createdAt: "2026-12-07T00:00:00.000Z", updatedAt: "2026-12-07T00:00:00.000Z" },
      ],
      createCatalogueEntry: async (input: Record<string, unknown>) => {
        if (createFailure) throw createFailure
        created.push(input)
        return {
          id: ROW,
          entry: input.entry,
          createdAt: "2026-12-07T00:00:00.000Z",
          updatedAt: "2026-12-07T00:00:00.000Z",
        }
      },
    }
  },
}))

const { GET, POST } = await import("./+server")

const BASE = "http://localhost/api/v1/shadow-ai/catalogue-entries"

function get(search = ""): Promise<Response> {
  const url = new URL(`${BASE}${search}`)
  return GET({ request: new Request(url), url, params: {} } as never) as Promise<Response>
}

function post(body: unknown): Promise<Response> {
  const url = new URL(BASE)
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return POST({ request, url, params: {} } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/catalogue-entries", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    createFailure = null
    roles.length = 0
    created.length = 0
    audits.length = 0
  })

  it("lists the organisation's entries for viewers, without caching", async () => {
    authMode = "viewer"
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = (await response.json()) as { data: Array<{ id: string; entry: { id: string } }> }
    expect(body.data.map((record) => record.entry.id)).toEqual([ENTRY.id])
    expect(roles).toEqual([["manage_security", "view_configuration"]])
  })

  it("refuses a query string on the list", async () => {
    expect((await get("?all=1")).status).toBe(400)
  })

  it("creates an entry for a security manager and audits it", async () => {
    const response = await post({ entry: ENTRY })
    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ tenantId: "tenant-1", userId: CONSOLE_USER, entry: { id: ENTRY.id } })
    expect(roles).toEqual(["manage_security"])
    expect(audits).toEqual([
      {
        action: "shadow_ai_catalogue_entry.create",
        resource: "shadow_ai_catalogue_entry",
        resourceId: ROW,
        forceLog: true,
        details: { entryId: ENTRY.id, source: "mcp_server", change: { v: 1, fields: ["entry"], masked: [] } },
      },
    ])
  })

  it("refuses an entry outside the custom prefix or with unknown fields", async () => {
    expect((await post({ entry: { ...ENTRY, id: "mcp.acme.internal-tools" } })).status).toBe(400)
    expect((await post({ entry: ENTRY, run: true })).status).toBe(400)
    expect((await post({ entry: { ...ENTRY, match: { npm: [], script: "x" } } })).status).toBe(400)
    expect(created).toEqual([])
    expect(audits).toEqual([])
  })

  it("passes a store conflict through without auditing", async () => {
    createFailure = new ApiError(409, "exists", "shadow_ai_catalogue_entry_exists")
    const response = await post({ entry: ENTRY })
    expect(response.status).toBe(409)
    expect(audits).toEqual([])
  })

  it("answers 401 and 403 before touching the store", async () => {
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    expect((await post({ entry: ENTRY })).status).toBe(401)
    authMode = "member"
    expect((await get()).status).toBe(403)
    authMode = "viewer"
    expect((await post({ entry: ENTRY })).status).toBe(403)
    expect(created).toEqual([])
  })

  it("refuses without the shadowAi licence or the Enterprise edition", async () => {
    licensed = false
    expect((await get()).status).toBe(403)
    expect((await post({ entry: ENTRY })).status).toBe(403)
    licensed = true
    editionPresent = false
    const response = await post({ entry: ENTRY })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("license_required")
    expect(created).toEqual([])
  })
})
