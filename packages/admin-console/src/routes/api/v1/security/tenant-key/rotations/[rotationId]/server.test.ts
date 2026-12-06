import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualJob from "#lib/server/data-key-rotation/job.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { readSseStream, type SseMessage } from "@ellmgate-ai/util/sse"

const access = createAccessSimulator()
const JOB_ID = "01a21f73-9c00-7000-8000-000000000001"
const loads: Array<{ tenantId: string; rotationId: string }> = []
const state: { status: "running" | "succeeded" } = { status: "succeeded" }

function job() {
  return {
    jobId: JOB_ID,
    kind: "tenant_data_key_rotation",
    status: state.status,
    createdAt: "2026-11-28T00:00:00.000Z",
    finishedAt: state.status === "succeeded" ? "2026-11-28T00:01:00.000Z" : null,
    result: state.status === "succeeded" ? { fromVersion: 1, toVersion: 2, resealed: 4 } : null,
    error: null,
    rotation: { id: JOB_ID },
  }
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/data-key-rotation/job.ts", () => ({
  ...actualJob,
  loadRotationJob: async (tenantId: string, rotationId: string) => {
    loads.push({ tenantId, rotationId })
    if (tenantId !== HOME_TENANT_ID || rotationId !== JOB_ID) {
      throw new ApiError(404, "The job was not found", "job_not_found")
    }
    return job()
  },
}))

const { GET } = await import("./+server")

const read = (rotationId: string, headers?: Record<string, string>) =>
  GET(routeEvent(`http://localhost/api/v1/security/tenant-key/rotations/${rotationId}`, { headers }, { rotationId }))

describe("GET /api/v1/security/tenant-key/rotations/{rotationId}", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    loads.length = 0
    state.status = "succeeded"
  })

  it("answers 401 without a session and reads nothing", async () => {
    access.signOut()
    expect((await read(JOB_ID)).status).toBe(401)
    expect(loads).toEqual([])
  })

  it("answers 403 to a user who can neither manage the platform nor view configuration", async () => {
    access.signIn(principal())
    expect((await read(JOB_ID)).status).toBe(403)
    expect(loads).toEqual([])
  })

  it("refuses a malformed job id before reading", async () => {
    const response = await read("not-a-uuid")
    expect(response.status).toBe(400)
    expect(loads).toEqual([])
  })

  it("answers the job as JSON, scoped to the caller's tenant", async () => {
    const response = await read(JOB_ID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: job() })
    expect(loads).toEqual([{ tenantId: HOME_TENANT_ID, rotationId: JOB_ID }])
  })

  it("answers 404 job_not_found for another tenant's job (IDOR negative control)", async () => {
    access.signIn(adminPrincipal({ tenantId: FOREIGN_TENANT_ID }))
    const response = await read(JOB_ID)
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: "job_not_found" } })
  })

  it("streams one job.succeeded event for a finished job when asked for an event stream", async () => {
    const response = await read(JOB_ID, { accept: "text/event-stream" })
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    const events: SseMessage[] = []
    await readSseStream(response.body!, (message) => {
      events.push(message)
    })
    expect(events.map((event) => event.event)).toEqual(["job.succeeded"])
    expect(JSON.parse(events[0]!.data)).toEqual(job())
  })
})
