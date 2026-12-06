import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

let authMode: "admin" | "member" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const exports: string[] = []
const audits: Array<Record<string, unknown> | undefined> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Insufficient permissions")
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
      fleetSbom: async (tenantId: string) => {
        exports.push(tenantId)
        return {
          filename: 'bad"name\r\n.json',
          componentCount: 7,
          document: { bomFormat: "CycloneDX", specVersion: "1.6", components: [] },
        }
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(search = ""): Promise<Response> {
  const url = new URL(`http://localhost/api/v1/shadow-ai-sbom${search}`)
  return GET({ request: new Request(url), url } as never) as Promise<Response>
}

describe("GET /api/v1/shadow-ai-sbom", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    exports.length = 0
    audits.length = 0
  })

  it("downloads the fleet SBOM for the caller's deployment and audits the export", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(exports).toEqual(["tenant-1"])
    expect(audits).toEqual([
      { forceLog: true, resource: "shadow_ai_sbom", action: "export", details: { scope: "fleet", components: 7 } },
    ])
  })

  it("never echoes an unsafe file name into the download header", async () => {
    const response = await get()
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="shadow-ai-sbom.cdx.json"')
  })

  it("answers 401, 403 and the licence refusal before any export", async () => {
    authMode = "anonymous"
    expect((await get()).status).toBe(401)
    authMode = "member"
    expect((await get()).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await get()).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await get()).status).toBe(403)
    expect(exports).toEqual([])
    expect(audits).toEqual([])
  })

  it("refuses unknown query parameters", async () => {
    expect((await get("?tenantId=other")).status).toBe(400)
    expect(exports).toEqual([])
  })
})
