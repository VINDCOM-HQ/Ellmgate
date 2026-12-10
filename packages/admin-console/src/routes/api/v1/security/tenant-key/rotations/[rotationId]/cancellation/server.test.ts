import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import { ApiError } from "#lib/server/api-utils.ts"

const access = createAccessSimulator()
const ROTATION_ID = "01a21f73-9c00-7000-8000-000000000001"
const cancels: Array<{ tenantId: string; rotationId: string; cancelledBy: string | null }> = []
const audits: Array<{ status: number; action?: string; resourceId?: string; details?: Record<string, unknown> }> = []
const refusal: { current: ApiError | null } = { current: null }
const VIEW = {
  id: ROTATION_ID,
  status: "cancelled",
  phase: "cancelled",
  fromVersion: 1,
  toVersion: 2,
  resealed: 3,
  remaining: 0,
  unreadable: 1,
  blockedReason: "tenant_secret_unreadable",
  families: [],
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:05:00.000Z",
  completedAt: null,
  cancelledAt: "2026-11-28T00:05:00.000Z",
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    _request: unknown,
    status: number,
    options?: { action?: string; resourceId?: string; details?: Record<string, unknown> },
  ) => {
    audits.push({ status, ...options })
  },
}))
mock.module("#lib/server/data-key-rotation/cancel.ts", () => ({
  cancelTenantDataKeyRotation: async (tenantId: string, rotationId: string, cancelledBy: string | null) => {
    if (refusal.current) throw refusal.current
    if (tenantId !== HOME_TENANT_ID) throw new ApiError(404, "The job was not found", "job_not_found")
    cancels.push({ tenantId, rotationId, cancelledBy })
    return VIEW
  },
}))

const { POST } = await import("./+server")

const PATH = (rotationId: string) => `/api/v1/security/tenant-key/rotations/${rotationId}/cancellation`

const cancel = (rotationId: string = ROTATION_ID, body?: unknown) =>
  POST(
    routeEvent(
      `http://localhost${PATH(rotationId)}`,
      {
        method: "POST",
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { rotationId },
    ),
  )

describe("POST /api/v1/security/tenant-key/rotations/{rotationId}/cancellation", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    cancels.length = 0
    audits.length = 0
    refusal.current = null
  })

  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck(PATH(ROTATION_ID), "POST")).toBe(true)
  })

  it("answers 401 without a session and cancels nothing", async () => {
    access.signOut()
    expect((await cancel()).status).toBe(401)
    expect(cancels).toEqual([])
  })

  it("answers 403 to a user who cannot manage the platform", async () => {
    access.signIn(principal())
    expect((await cancel()).status).toBe(403)
    expect(cancels).toEqual([])
  })

  it("refuses a malformed job id or any body field before cancelling", async () => {
    expect((await cancel("not-a-uuid")).status).toBe(400)
    const named = await cancel(ROTATION_ID, { tenantId: FOREIGN_TENANT_ID })
    expect(named.status).toBe(400)
    expect(cancels).toEqual([])
  })

  it("cancels the caller's own rotation, answers the job as failed with the cancellation error, and audits it", async () => {
    const response = await cancel()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: {
        jobId: ROTATION_ID,
        kind: "tenant_data_key_rotation",
        status: "failed",
        createdAt: VIEW.startedAt,
        finishedAt: VIEW.cancelledAt,
        result: null,
        error: {
          code: "rotation_cancelled",
          message:
            "The data key rotation was cancelled. The previous key stays active and every stored value stays readable.",
        },
        rotation: VIEW,
      },
    })
    expect(cancels).toEqual([
      { tenantId: HOME_TENANT_ID, rotationId: ROTATION_ID, cancelledBy: adminPrincipal().userId },
    ])
    expect(audits).toEqual([
      {
        status: 200,
        forceLog: true,
        action: "data_key_rotation_cancelled",
        resource: "tenant_data_key",
        resourceId: ROTATION_ID,
        details: {
          fromVersion: 1,
          toVersion: 2,
          keptVersion: 1,
          reason: "tenant_secret_unreadable",
          change: { v: 1, fields: ["status"], masked: [] },
        },
      },
    ])
  })

  it("answers 404 job_not_found for another tenant's rotation (IDOR negative control)", async () => {
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    const response = await cancel()
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: "job_not_found" } })
    expect(audits).toEqual([])
  })

  it("answers 409 rotation_not_cancellable for a rotation that is not blocked by an unreadable value", async () => {
    refusal.current = new ApiError(
      409,
      "Only a running rotation that is blocked by a stored value that cannot be opened can be cancelled",
      "rotation_not_cancellable",
    )
    const response = await cancel()
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: "rotation_not_cancellable" } })
    expect(audits).toEqual([])
  })
})
