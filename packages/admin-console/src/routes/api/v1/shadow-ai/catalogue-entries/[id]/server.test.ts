import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const ROW = "c1000000-0000-4000-8000-000000000001"
const FOREIGN = "f1000000-0000-4000-8000-000000000009"

const ENTRY = {
  id: "custom.mcp.acme.internal-tools",
  name: "Acme internal tools",
  vendor: "Acme",
  source: "mcp_server",
  match: { npm: ["@acme/internal-tools-mcp"] },
}

let authMode: "admin" | "viewer" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const updates: Array<Record<string, unknown>> = []
const deletes: Array<{ tenantId: string; id: string }> = []
const audits: Array<Record<string, unknown> | undefined> = []

const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, role: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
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
      updateCatalogueEntry: async (input: Record<string, unknown>) => {
        updates.push(input)
        if (input.id !== ROW) return null
        return {
          id: ROW,
          entry: input.entry,
          createdAt: "2026-12-07T00:00:00.000Z",
          updatedAt: "2026-12-07T01:00:00.000Z",
        }
      },
      deleteCatalogueEntry: async (tenantId: string, id: string) => {
        deletes.push({ tenantId, id })
        return id === ROW
      },
    }
  },
}))

const { PUT, DELETE } = await import("./+server")

function url(id: string): URL {
  return new URL(`http://localhost/api/v1/shadow-ai/catalogue-entries/${id}`)
}

function put(id: string, body: unknown): Promise<Response> {
  const request = new Request(url(id), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return PUT({ request, url: url(id), params: { id } } as never) as Promise<Response>
}

function remove(id: string): Promise<Response> {
  const request = new Request(url(id), { method: "DELETE" })
  return DELETE({ request, url: url(id), params: { id } } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/catalogue-entries/{id}", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    updates.length = 0
    deletes.length = 0
    audits.length = 0
  })

  it("updates an entry and audits the change", async () => {
    const response = await put(ROW, { entry: { ...ENTRY, name: "Renamed" } })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(updates[0]).toMatchObject({
      tenantId: "tenant-1",
      userId: CONSOLE_USER,
      id: ROW,
      entry: { name: "Renamed" },
    })
    expect(audits).toEqual([
      {
        action: "shadow_ai_catalogue_entry.update",
        resource: "shadow_ai_catalogue_entry",
        resourceId: ROW,
        forceLog: true,
        details: {
          entryId: ENTRY.id,
          source: "mcp_server",
          change: { v: 1, fields: expect.arrayContaining(["entry.name"]), masked: [] },
        },
      },
    ])
  })

  it("answers 404 for an entry the tenant does not hold", async () => {
    expect((await put(FOREIGN, { entry: ENTRY })).status).toBe(404)
    expect((await remove(FOREIGN)).status).toBe(404)
    expect(audits).toEqual([])
  })

  it("deletes an entry and audits it", async () => {
    const response = await remove(ROW)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { deleted: true } })
    expect(deletes).toEqual([{ tenantId: "tenant-1", id: ROW }])
    expect(audits).toEqual([
      {
        action: "shadow_ai_catalogue_entry.delete",
        resource: "shadow_ai_catalogue_entry",
        resourceId: ROW,
        forceLog: true,
        details: { change: { v: 1, fields: ["entry"], masked: [] } },
      },
    ])
  })

  it("refuses an id that is not a UUID and an invalid entry", async () => {
    expect((await put("not-a-uuid", { entry: ENTRY })).status).toBe(400)
    expect((await remove("not-a-uuid")).status).toBe(400)
    expect((await put(ROW, { entry: { ...ENTRY, source: "cli_tool" } })).status).toBe(400)
    expect(updates).toEqual([])
    expect(deletes).toEqual([])
  })

  it("needs a security manager, the licence and the Enterprise edition", async () => {
    authMode = "anonymous"
    expect((await remove(ROW)).status).toBe(401)
    authMode = "viewer"
    expect((await put(ROW, { entry: ENTRY })).status).toBe(403)
    expect((await remove(ROW)).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await remove(ROW)).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await put(ROW, { entry: ENTRY })).status).toBe(403)
    expect(updates).toEqual([])
    expect(deletes).toEqual([])
  })
})
