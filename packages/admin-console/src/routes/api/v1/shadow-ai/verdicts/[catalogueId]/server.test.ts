import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const KNOWN = "agent.anthropic.claude-code"
const UNKNOWN = "agent.acme.ghost"

let authMode: "admin" | "viewer" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const sets: Array<Record<string, unknown>> = []
const clears: Array<{ tenantId: string; catalogueId: string }> = []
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
      listVerdicts: async () => [],
      setVerdict: async (input: Record<string, unknown>) => {
        sets.push(input)
        if (input.catalogueId !== KNOWN) throw new ApiError(404, "No catalogue entry has this id")
        return {
          catalogueId: input.catalogueId,
          decision: input.decision,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          updatedAt: "2026-12-08T00:00:00.000Z",
        }
      },
      clearVerdict: async (tenantId: string, catalogueId: string) => {
        clears.push({ tenantId, catalogueId })
        return catalogueId === KNOWN
      },
    }
  },
}))

const { PUT, DELETE } = await import("./+server")

function url(catalogueId: string, query = ""): URL {
  return new URL(`http://localhost/api/v1/shadow-ai/verdicts/${encodeURIComponent(catalogueId)}${query}`)
}

function put(catalogueId: string, body: unknown, query = ""): Promise<Response> {
  const target = url(catalogueId, query)
  const request = new Request(target, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return PUT({ request, url: target, params: { catalogueId } } as never) as Promise<Response>
}

function remove(catalogueId: string): Promise<Response> {
  const request = new Request(url(catalogueId), { method: "DELETE" })
  return DELETE({ request, url: url(catalogueId), params: { catalogueId } } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/verdicts/{catalogueId}", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    sets.length = 0
    clears.length = 0
    audits.length = 0
  })

  it("sets a verdict for the caller's tenant and audits the decision without the reason text", async () => {
    const response = await put(KNOWN, { decision: "approved", reason: "Licensed for engineering" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(sets).toEqual([
      {
        tenantId: "tenant-1",
        userId: CONSOLE_USER,
        catalogueId: KNOWN,
        decision: "approved",
        reason: "Licensed for engineering",
      },
    ])
    expect(audits).toEqual([
      {
        action: "shadow_ai_verdict.set",
        resource: "shadow_ai_verdict",
        forceLog: true,
        details: {
          decision: "approved",
          reasonGiven: true,
          change: { v: 1, fields: ["catalogueId", "decision", "reason"], masked: ["reason"] },
        },
      },
    ])
  })

  it("answers 404 for an id that names no catalogue entry and audits nothing", async () => {
    expect((await put(UNKNOWN, { decision: "unapproved" })).status).toBe(404)
    expect(audits).toEqual([])
  })

  it("clears a verdict and audits it, and answers 404 when none is set", async () => {
    const response = await remove(KNOWN)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { cleared: true } })
    expect(audits).toEqual([
      {
        action: "shadow_ai_verdict.clear",
        resource: "shadow_ai_verdict",
        forceLog: true,
        details: { change: { v: 1, fields: [], masked: [] } },
      },
    ])
    expect((await remove(UNKNOWN)).status).toBe(404)
    expect(audits).toHaveLength(1)
  })

  it("refuses generic, malformed and traversal ids before reaching the store", async () => {
    for (const bad of ["mcp.unclassified.server", "../etc/passwd", "agent.anthropic.claude-code/x", "AGENT.A.B"]) {
      expect((await put(bad, { decision: "approved" })).status).toBe(400)
      expect((await remove(bad)).status).toBe(400)
    }
    expect(sets).toEqual([])
    expect(clears).toEqual([])
  })

  it("refuses an invalid body and unexpected query parameters", async () => {
    expect((await put(KNOWN, { decision: "unclassified" })).status).toBe(400)
    expect((await put(KNOWN, { decision: "approved", extra: 1 })).status).toBe(400)
    expect((await put(KNOWN, { decision: "approved", reason: "bad\u0000" })).status).toBe(400)
    expect((await put(KNOWN, { decision: "approved" }, "?tenantId=other")).status).toBe(400)
    expect(sets).toEqual([])
  })

  it("needs a security manager, the licence and the Enterprise edition", async () => {
    authMode = "anonymous"
    expect((await put(KNOWN, { decision: "approved" })).status).toBe(401)
    authMode = "viewer"
    expect((await put(KNOWN, { decision: "approved" })).status).toBe(403)
    expect((await remove(KNOWN)).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await put(KNOWN, { decision: "approved" })).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await remove(KNOWN)).status).toBe(403)
    expect(sets).toEqual([])
    expect(clears).toEqual([])
  })
})
