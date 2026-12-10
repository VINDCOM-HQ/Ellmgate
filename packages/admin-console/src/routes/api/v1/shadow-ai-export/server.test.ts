import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

let authMode: "admin" | "outsider" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const calls: Array<{ tenantId: string; scope: string }> = []
const audits: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, roles: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "outsider") throw new ApiError(403, "Insufficient permissions")
    expect(roles).toEqual(["manage_security", "view_configuration"])
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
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
      findingRows: async (tenantId: string, scope: string) => {
        calls.push({ tenantId, scope })
        return []
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(query = ""): Promise<Response> {
  const target = new URL(`http://localhost/api/v1/shadow-ai-export${query}`)
  return GET({ request: new Request(target), url: target } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai-export", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    calls.length = 0
    audits.length = 0
  })

  it("downloads the caller's tenant findings as CSV and audits the export", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="shadow-ai-findings-\d{4}-\d{2}-\d{2}\.csv"$/,
    )
    expect((await response.text()).startsWith("device,platform,")).toBe(true)
    expect(calls).toEqual([{ tenantId: "tenant-1", scope: "all" }])
    expect(audits).toEqual([
      {
        forceLog: true,
        resource: "shadow_ai_findings",
        action: "export",
        details: { scope: "all", format: "csv", rows: 0 },
      },
    ])
  })

  it("exports only what needs action when asked", async () => {
    const response = await get("?scope=needs_action")
    expect(response.headers.get("content-disposition")).toContain("shadow-ai-needs-action-")
    expect(calls).toEqual([{ tenantId: "tenant-1", scope: "needs_action" }])
  })

  it("refuses an unknown scope or extra parameters", async () => {
    expect((await get("?scope=everything")).status).toBe(400)
    expect((await get("?tenantId=other")).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("needs a security reader, the licence and the Enterprise edition", async () => {
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    authMode = "outsider"
    expect((await get()).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await get()).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await get()).status).toBe(403)
    expect(calls).toEqual([])
    expect(audits).toEqual([])
  })
})
