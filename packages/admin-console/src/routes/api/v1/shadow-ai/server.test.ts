import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

let authMode: "admin" | "member" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const reports: string[] = []
const AGENTS = [
  {
    id: "a1000000-0000-4000-8000-000000000001",
    userId: "u1000000-0000-4000-8000-000000000001",
    userEmail: "user1@example.test",
    hostname: "host-1",
    platform: "darwin",
    findings: [],
    lastScannedAt: "2026-11-03T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z",
  },
  {
    id: "a2000000-0000-4000-8000-000000000002",
    userId: "u2000000-0000-4000-8000-000000000002",
    userEmail: "user2@example.test",
    hostname: "host-2",
    platform: "darwin",
    findings: [],
    lastScannedAt: "2026-11-02T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
  },
  {
    id: "a3000000-0000-4000-8000-000000000003",
    userId: "u3000000-0000-4000-8000-000000000003",
    userEmail: "user3@example.test",
    hostname: "host-3",
    platform: "darwin",
    findings: [],
    lastScannedAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  },
]

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Insufficient permissions: admin role required")
    return { tenantId: "tenant-1", userId: "subject-1" }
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
      fleetReport: async (tenantId: string) => {
        reports.push(tenantId)
        return {
          agents: AGENTS,
          summary: { totalAgentsScanned: 3, agentsWithFindings: 0, components: [] },
          discoveryEnabled: true,
        }
      },
    }
  },
}))

const { GET } = await import("./+server")
const listAt = (search: string) => {
  const url = new URL(`http://localhost/api/v1/shadow-ai${search}`)
  return GET({ request: new Request(url), url } as never) as Promise<Response>
}
const call = () => listAt("")

describe("GET /api/v1/shadow-ai", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    reports.length = 0
  })

  it("lists the agents of the caller's tenant, most recently scanned first, as a page", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.data.map((row: { hostname: string }) => row.hostname)).toEqual(["host-1", "host-2", "host-3"])
    expect(body.nextCursor).toBeNull()
    expect(reports).toEqual(["tenant-1"])
  })

  it("pages by cursor until nextCursor is null", async () => {
    const first = await (await listAt("?limit=2")).json()
    expect(first.data.map((row: { hostname: string }) => row.hostname)).toEqual(["host-1", "host-2"])
    const second = await (await listAt(`?limit=2&cursor=${first.nextCursor}`)).json()
    expect(second.data.map((row: { hostname: string }) => row.hostname)).toEqual(["host-3"])
    expect(second.nextCursor).toBeNull()
  })

  it("answers 400 to an invalid limit, an offset or a bad cursor", async () => {
    for (const search of ["?limit=0", "?limit=501", "?offset=2", "?page=2", "?cursor=bad*cursor"]) {
      expect({ search, status: (await listAt(search)).status }).toEqual({ search, status: 400 })
    }
  })

  it("returns 401 before any licence or edition check", async () => {
    authMode = "anonymous"
    licensed = false
    expect((await call()).status).toBe(401)
  })

  it("returns the licence 403 without shadowAi", async () => {
    licensed = false
    expect((await call()).status).toBe(403)
    expect(reports).toEqual([])
  })

  it("returns 403 license_required when the Enterprise package is absent", async () => {
    editionPresent = false
    const response = await call()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
  })
})

describe("GET /api/v1/shadow-ai access", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    reports.length = 0
  })

  it("answers 403 to a member without the admin role and never builds a report", async () => {
    authMode = "member"
    expect((await call()).status).toBe(403)
    expect(reports).toEqual([])
  })

  it("refuses a query that names a foreign tenant (IDOR) and never builds that report", async () => {
    const response = await listAt("?tenantId=f9000000-0000-4000-8000-000000000009")
    expect(response.status).toBe(400)
    expect(reports).toEqual([])
  })
})
