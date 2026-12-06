import { describe, it, expect, mock, beforeEach } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()
const verifiedTenants: string[] = []
const auditCalls: Array<Record<string, unknown> | undefined> = []
const licenceState: { licensed: boolean } = { licensed: true }
const gate: { release: (() => void) | null } = { release: null }

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireRole: async (request: Request, permission: string | readonly string[]) =>
    access.requireRole(request, permission),
}))

mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => {
    if (!licenceState.licensed) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "Audit Trail requires an Enterprise licence")
    }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    auditCalls.push(options)
  },
}))

const report = {
  ok: false,
  chainStarted: true,
  checkedRows: 41,
  firstSeq: 1,
  lastSeq: 50,
  headHash: "f".repeat(64),
  prunedThroughSeq: 0,
  preChainRows: 3,
  unchainedRows: 0,
  triggerEnabled: true,
  signaturesChecked: 40,
  brokenAt: { kind: "row_hash_mismatch", seq: 42, id: "c0000000-0000-4000-8000-000000000042", createdAt: null },
  verifiedAt: "2026-10-08T00:00:00.000Z",
}

mock.module("#lib/server/audit-chain-verify.ts", () => ({
  verifyAuditChain: async (tenantId: string) => {
    verifiedTenants.push(tenantId)
    if (gate.release === null) return report
    await new Promise<void>((resolve) => {
      gate.release = resolve
    })
    return report
  },
}))

const { POST } = await import("./+server")

const verifyEvent = () => routeEvent("http://localhost/api/v1/audit-trail/verifications", { method: "POST" })

describe("POST /api/v1/audit-trail/verifications", () => {
  beforeEach(() => {
    verifiedTenants.length = 0
    auditCalls.length = 0
    licenceState.licensed = true
    gate.release = null
    access.signIn(adminPrincipal())
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await POST(verifyEvent())).status).toBe(401)
    expect(verifiedTenants).toEqual([])
  })

  it("returns 403 for a member who can only view the audit trail", async () => {
    access.signIn(principal({ flags: { view_audit_trail: true } }))
    expect((await POST(verifyEvent())).status).toBe(403)
    expect(verifiedTenants).toEqual([])
  })

  it("returns 403 without the Audit Trail licence", async () => {
    licenceState.licensed = false
    expect((await POST(verifyEvent())).status).toBe(403)
    expect(verifiedTenants).toEqual([])
  })

  it("verifies only the caller's tenant and reports the first broken link", async () => {
    const res = await POST(verifyEvent())
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = (await res.json()) as { data: typeof report }
    expect(body.data.brokenAt).toMatchObject({ kind: "row_hash_mismatch", seq: 42 })
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    await POST(verifyEvent())
    expect(verifiedTenants).toEqual([HOME_TENANT_ID, FOREIGN_TENANT_ID])
  })

  it("audits the verification outcome", async () => {
    await POST(verifyEvent())
    expect(auditCalls[0]).toMatchObject({
      action: "verify",
      resource: "audit_trail",
      details: { ok: false, checkedRows: 41, lastSeq: 50, brokenAt: { kind: "row_hash_mismatch", seq: 42 } },
    })
  })

  it("refuses a second concurrent verification for the same tenant", async () => {
    gate.release = () => undefined
    const first = POST(verifyEvent())
    while (verifiedTenants.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    const second = await POST(verifyEvent())
    expect(second.status).toBe(409)
    gate.release?.()
    expect((await first).status).toBe(200)
  })
})
