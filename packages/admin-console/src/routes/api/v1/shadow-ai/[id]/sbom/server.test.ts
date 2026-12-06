import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const DEVICE = "a1000000-0000-4000-8000-000000000001"
const FOREIGN = "f1000000-0000-4000-8000-000000000009"

let authMode: "admin" | "member" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const lookups: Array<{ tenantId: string; id: string }> = []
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
      deviceSbom: async (tenantId: string, id: string) => {
        lookups.push({ tenantId, id })
        if (id !== DEVICE) return null
        return {
          filename: "shadow-ai-sbom-host-1.cdx.json",
          componentCount: 2,
          document: { bomFormat: "CycloneDX", specVersion: "1.6", components: [] },
        }
      },
    }
  },
}))

const { GET } = await import("./+server")

function get(id: string, search = ""): Promise<Response> {
  const url = new URL(`http://localhost/api/v1/shadow-ai/${id}/sbom${search}`)
  return GET({ request: new Request(url), url, params: { id } } as never) as Promise<Response>
}

describe("GET /api/v1/shadow-ai/{id}/sbom", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    lookups.length = 0
    audits.length = 0
  })

  it("downloads the device SBOM as CycloneDX JSON and audits the export", async () => {
    const response = await get(DEVICE)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("application/vnd.cyclonedx+json; version=1.6")
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="shadow-ai-sbom-host-1.cdx.json"')
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(((await response.json()) as { bomFormat: string }).bomFormat).toBe("CycloneDX")
    expect(audits).toEqual([
      {
        forceLog: true,
        resource: "shadow_ai_sbom",
        resourceId: DEVICE,
        action: "export",
        details: { scope: "device", components: 2 },
      },
    ])
  })

  it("answers 401 to an anonymous caller and 403 without the permission", async () => {
    authMode = "anonymous"
    expect((await get(DEVICE)).status).toBe(401)
    authMode = "member"
    expect((await get(DEVICE)).status).toBe(403)
    expect(lookups).toEqual([])
  })

  it("refuses without the licence or the Enterprise package", async () => {
    licensed = false
    expect((await get(DEVICE)).status).toBe(403)
    licensed = true
    editionPresent = false
    const response = await get(DEVICE)
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("license_required")
    expect(audits).toEqual([])
  })

  it("answers 404 for a device outside the deployment without auditing an export", async () => {
    expect((await get(FOREIGN)).status).toBe(404)
    expect(lookups).toEqual([{ tenantId: "tenant-1", id: FOREIGN }])
    expect(audits).toEqual([])
  })

  it("validates the id and refuses unknown query parameters", async () => {
    expect((await get("not-a-uuid")).status).toBe(400)
    expect((await get(DEVICE, "?format=spdx")).status).toBe(400)
    expect(lookups).toEqual([])
  })
})
