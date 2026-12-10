import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
} from "#lib/server/route-access.test-fixture.ts"
import { csrfEnforcingAccess, siemRequest } from "#lib/server/siem-route-access.test-fixture.ts"

const access = createAccessSimulator()
let exportError: Error | null = null
let licensed = true
let auditExportLicensed = true
const featuresChecked: string[] = []
let exports: Array<Record<string, unknown>> = []
let audits: Array<{ status: number; details: Record<string, unknown> }> = []
mock.module("#lib/server/department-auth.ts", () => ({
  requirePermission: csrfEnforcingAccess(access).requirePermission,
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    featuresChecked.push(feature)
    if (!licensed) throw new ApiError(403, "Enterprise licence required")
    if (feature === "auditExport" && !auditExportLicensed) throw new ApiError(403, "Enterprise licence required")
  },
}))
mock.module("#lib/server/siem-export.ts", () => ({
  runManualSiemExport: async (config: Record<string, unknown>) => {
    exports.push(config)
    if (exportError) throw exportError
    return { exportedLines: 1, batchId: "siem_0123456789abcdef0123456789abcdef" }
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, entry: { details: Record<string, unknown> }) => {
    audits.push({ status, details: entry.details })
  },
}))
const { POST } = await import("./+server")
const PATH = "/api/v1/observability/siem-export"
const invoke = (body: unknown, options: { csrf?: boolean; raw?: string } = {}) =>
  POST({ request: siemRequest(PATH, "POST", body, options) } as never)
const invokeWithKey = (body: unknown, key: string) => {
  const request = siemRequest(PATH, "POST", body)
  const headers = new Headers(request.headers)
  headers.set("idempotency-key", key)
  return POST({ request: new Request(request, { headers }) } as never)
}

describe("POST /api/v1/observability/siem-export", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    licensed = true
    auditExportLicensed = true
    featuresChecked.length = 0
    exportError = null
    exports = []
    audits = []
  })
  it("requires authentication, CSRF, the permission and Enterprise activation before reading events", async () => {
    access.signOut()
    expect((await invoke({})).status).toBe(401)
    access.signIn(adminPrincipal())
    expect((await invoke({}, { csrf: false })).status).toBe(403)
    access.signIn(principal())
    expect((await invoke({})).status).toBe(403)
    access.signIn(adminPrincipal())
    licensed = false
    expect((await invoke({})).status).toBe(403)
    expect(exports).toHaveLength(0)
  })
  it("allows a caller holding only the observability permission", async () => {
    access.signIn(principal({ flags: { manage_observability_dashboards: true } }))
    expect((await invoke({})).status).toBe(202)
  })
  it("needs the auditExport licence when the export includes audit events", async () => {
    auditExportLicensed = false
    expect((await invoke({ includeAudit: true })).status).toBe(403)
    expect(exports).toHaveLength(0)
    expect(featuresChecked).toEqual(["siemExport", "auditExport"])
    featuresChecked.length = 0
    expect((await invoke({ includeAudit: false, includeLogs: true })).status).toBe(202)
    expect(featuresChecked).toEqual(["siemExport"])
  })
  it("refuses a caller-chosen destination; delivery goes only to the configured signed webhook", async () => {
    expect((await invoke({ webhookUrl: "https://attacker.example/collect" })).status).toBe(400)
    expect(exports).toHaveLength(0)
  })
  it("reports a missing destination or signing secret as 409 without recording success", async () => {
    exportError = new ApiError(409, "Generate a SIEM signing secret before exporting", "siem_signing_secret_missing")
    const response = await invoke({})
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe("siem_signing_secret_missing")
    expect(audits).toHaveLength(0)
  })
  it("reports oversized exports without recording success", async () => {
    exportError = new ApiError(413, "Export exceeds 5000 records; choose a narrower time range")
    const response = await invoke({})
    expect(response.status).toBe(413)
    expect((await response.json()).error.message).toContain("narrower time range")
    expect(audits).toHaveLength(0)
  })
  it("delivers sub-hour ranges and returns the batch id and selected bounds in a data envelope", async () => {
    const bounds = { since: "2026-10-13T01:00:00Z", until: "2026-10-13T01:01:00Z" }
    const response = await invoke(bounds)
    expect(response.status).toBe(202)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(exports[0]!.since).toEqual(new Date(bounds.since))
    expect(await response.json()).toEqual({
      data: {
        exportedLines: 1,
        batchId: "siem_0123456789abcdef0123456789abcdef",
        since: "2026-10-13T01:00:00.000Z",
        until: "2026-10-13T01:01:00.000Z",
      },
    })
    expect(audits[0]?.details).toMatchObject({
      exportedLines: 1,
      batchId: "siem_0123456789abcdef0123456789abcdef",
      since: "2026-10-13T01:00:00.000Z",
      until: "2026-10-13T01:01:00.000Z",
      change: { v: 1, fields: [], masked: [] },
    })
  })
  it("exports only the caller's own tenant and rejects tenant overrides", async () => {
    expect((await invoke({ tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
    expect(exports).toHaveLength(0)
    expect((await invoke({})).status).toBe(202)
    expect(exports[0]!.tenantId).toBe(HOME_TENANT_ID)
  })
  it("delivers once per Idempotency-Key with 202 and replays the stored reply with 200", async () => {
    const key = crypto.randomUUID()
    const first = await invokeWithKey({ hours: 2 }, key)
    expect(first.status).toBe(202)
    const replay = await invokeWithKey({ hours: 2 }, key)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(await first.json())
    expect(exports).toHaveLength(1)
    expect(audits).toHaveLength(1)
  })
  it("refuses a reused Idempotency-Key with a different body and a malformed key", async () => {
    const key = crypto.randomUUID()
    expect((await invokeWithKey({ hours: 2 }, key)).status).toBe(202)
    const reused = await invokeWithKey({ hours: 3 }, key)
    expect(reused.status).toBe(409)
    expect((await reused.json()).error.code).toBe("idempotency_key_reused")
    const malformed = await invokeWithKey({ hours: 2 }, "not a key")
    expect(malformed.status).toBe(400)
    expect((await malformed.json()).error.code).toBe("invalid_idempotency_key")
    expect(exports).toHaveLength(1)
  })
  it("rejects partial ranges, out-of-range hours and malformed JSON", async () => {
    expect((await invoke({ since: "2026-10-13T01:00:00Z" })).status).toBe(400)
    expect((await invoke({ hours: 0 })).status).toBe(400)
    expect((await invoke({ hours: 169 })).status).toBe(400)
    expect((await invoke(undefined, { raw: "{" })).status).toBe(400)
    expect(exports).toHaveLength(0)
  })
})
