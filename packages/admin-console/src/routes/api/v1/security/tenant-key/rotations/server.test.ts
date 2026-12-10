import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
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
const rotations: string[] = []
const audits: Array<{ status: number; action?: string; resourceId?: string; details?: Record<string, unknown> }> = []
const kicked: string[] = []
const refusal: { current: ApiError | null } = { current: null }
const ROTATION_ID = "01a21f73-9c00-7000-8000-000000000001"
const VIEW = {
  id: ROTATION_ID,
  status: "running",
  phase: "resealing",
  fromVersion: 1,
  toVersion: 2,
  resealed: 0,
  remaining: 0,
  unreadable: 0,
  blockedReason: null,
  families: [],
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
  completedAt: null,
  cancelledAt: null,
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
mock.module("#lib/server/data-key-rotation/start.ts", () => ({
  startTenantDataKeyRotation: async (tenantId: string) => {
    if (refusal.current) throw refusal.current
    rotations.push(tenantId)
    return VIEW
  },
}))
mock.module("#lib/server/data-key-rotation/scheduler.ts", () => ({
  kickDataKeyRotation: (rotationId: string) => {
    kicked.push(rotationId)
  },
}))

const { POST } = await import("./+server")

const rotate = (body?: unknown) =>
  POST(
    routeEvent("http://localhost/api/v1/security/tenant-key/rotations", {
      method: "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )

describe("POST /api/v1/security/tenant-key/rotations", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    rotations.length = 0
    audits.length = 0
    kicked.length = 0
    refusal.current = null
  })

  it("is CSRF-checked for cookie sessions", () => {
    expect(requiresCsrfCheck("/api/v1/security/tenant-key/rotations", "POST")).toBe(true)
  })

  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await rotate()).status).toBe(401)
    expect(rotations).toEqual([])
  })

  it("answers 403 to a signed-in user who is not an admin", async () => {
    access.signIn(principal())
    expect((await rotate()).status).toBe(403)
    expect(rotations).toEqual([])
  })

  it("refuses a body that names a tenant or any other field without rotating (IDOR negative control)", async () => {
    const response = await rotate({ tenantId: "f9000000-0000-4000-8000-000000000009" })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("invalid_request")
    expect(rotations).toEqual([])
  })

  it("accepts an empty JSON object as the body", async () => {
    const response = await rotate({})
    expect(response.status).toBe(202)
    expect(rotations).toEqual([HOME_TENANT_ID])
  })

  it("starts a rotation job, answers 202 with the job and its Location, starts the re-seal and audits the start", async () => {
    const response = await rotate()
    expect(response.status).toBe(202)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("location")).toBe(`/api/v1/security/tenant-key/rotations/${ROTATION_ID}`)
    expect(await response.json()).toEqual({
      data: {
        jobId: ROTATION_ID,
        kind: "tenant_data_key_rotation",
        status: "running",
        createdAt: VIEW.startedAt,
        finishedAt: null,
        result: null,
        error: null,
        rotation: VIEW,
      },
    })
    expect(rotations).toEqual([HOME_TENANT_ID])
    expect(kicked).toEqual([ROTATION_ID])
    expect(audits).toEqual([
      {
        status: 202,
        forceLog: true,
        action: "data_key_rotation_started",
        resource: "tenant_data_key",
        resourceId: ROTATION_ID,
        details: { fromVersion: 1, toVersion: 2, change: { v: 1, fields: ["dataKey"], masked: ["dataKey"] } },
      },
    ])
  })

  it("answers 409 job_in_progress naming the running job, without starting another", async () => {
    refusal.current = new ApiError(409, "A data key rotation is already in progress", "job_in_progress", {
      details: { jobId: ROTATION_ID },
    })
    const response = await rotate()
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: "job_in_progress", details: { jobId: ROTATION_ID } } })
    expect(kicked).toEqual([])
    expect(audits).toEqual([])
  })

  it("answers 409 with the refusal code and audits nothing when rotation fails closed", async () => {
    refusal.current = new ApiError(409, "This tenant has no data key to rotate", "tenant_key_missing")
    const response = await rotate()
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: "tenant_key_missing" } })
    expect(rotations).toEqual([])
    expect(kicked).toEqual([])
    expect(audits).toEqual([])
  })

  it("answers 409 console_instance_outdated while an older console instance still reports, and starts nothing", async () => {
    refusal.current = new ApiError(
      409,
      "A console instance that predates the data key ring has reported in the last 15 minutes",
      "console_instance_outdated",
      { details: { requiredSchemaVersion: 282, reportedSchemaVersion: 281, instances: 1 } },
    )
    const response = await rotate()
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      error: { code: "console_instance_outdated", details: { requiredSchemaVersion: 282, reportedSchemaVersion: 281 } },
    })
    expect(kicked).toEqual([])
    expect(audits).toEqual([])
  })
})
