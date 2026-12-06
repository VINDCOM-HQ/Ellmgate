import { beforeEach, describe, expect, it, mock } from "bun:test"
import { createSseParser } from "@ellmgate-ai/util/sse"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { HiveMindJobApi } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import type { CourierJob, CourierResult } from "@vindcom/platform-core/enterprise-contracts/hivemind-courier"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLoader from "#lib/server/enterprise-loader.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const JOB_ID = "0193f0c8-1111-7000-8000-000000000001"
const UNKNOWN_JOB_ID = "0193f0c8-9999-7000-8000-000000000009"

const running: CourierJob = {
  jobId: JOB_ID,
  kind: "graph_rebuild",
  status: "running",
  createdAt: "2026-11-18T01:00:00.000Z",
  finishedAt: null,
  result: null,
  error: null,
}

const succeeded: CourierJob = {
  ...running,
  status: "succeeded",
  finishedAt: "2026-11-18T01:00:03.000Z",
  result: { sections: 5 },
  error: null,
}

const state = {
  authenticated: true,
  operatorAllowed: true,
  editionInstalled: true,
  lookups: [] as string[],
  settled: { ok: true, data: succeeded } as CourierResult<CourierJob>,
  courierConfigured: true,
}

const notFound: CourierResult<CourierJob> = {
  ok: false,
  reason: "refused",
  error: "HiveMind Courier refused the request",
  status: 404,
  code: "job_not_found",
}

const notConfigured: CourierResult<CourierJob> = {
  ok: false,
  reason: "not_configured",
  error: "HiveMind Courier is not configured",
  status: null,
  code: "not_configured",
}

const jobs: HiveMindJobApi = {
  get: async (jobId) => {
    state.lookups.push(jobId)
    if (!state.courierConfigured) return notConfigured
    return jobId === JOB_ID ? { ok: true, data: running } : notFound
  },
  awaitSettled: async () => state.settled,
}

function authContext() {
  if (!state.authenticated) throw new ApiError(401, "Authentication required", "unauthorized")
  return { tenantId: "a0000000-0000-4000-8000-000000000001", userId: "u1", email: "admin@example.test", session: null }
}

mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireAuth: async () => authContext() }))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  ...actualLoader,
  loadHiveMindConsoleServer: async () => {
    if (!state.editionInstalled) throw new ApiError(403, "Enterprise edition required", "license_required")
    return {
      requireOperator: async () => {
        authContext()
        if (!state.operatorAllowed) throw new ApiError(403, "Admin permission is required", "forbidden")
        return {}
      },
    }
  },
  loadHiveMindConsole: async () => ({ api: { jobs } }),
}))

const { GET } = await import("./+server")

function path(jobId: string): string {
  return `/api/v1/hivemind/jobs/${jobId}`
}

function get(jobId: string, accept = "application/json"): Promise<Response> {
  const request = new Request(`http://localhost${path(jobId)}`, { headers: { accept } })
  return GET({ request, params: { jobId } } as never) as Promise<Response>
}

async function codeOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  state.authenticated = true
  state.operatorAllowed = true
  state.editionInstalled = true
  state.lookups = []
  state.settled = { ok: true, data: succeeded }
  state.courierConfigured = true
})

describe("GET /api/v1/hivemind/jobs/{jobId}", () => {
  it("answers the job's current state as {data} with no-store", async () => {
    const response = await get(JOB_ID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: running })
  })

  it("streams the terminal job event when asked for text/event-stream", async () => {
    const response = await get(JOB_ID, "text/event-stream")
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    const parser = createSseParser()
    const messages = [...parser.pushBytes(new Uint8Array(await response.arrayBuffer())), ...parser.finish()]
    expect(messages.map((message) => message.event)).toEqual(["job.succeeded"])
    expect(JSON.parse(messages[0]?.data ?? "{}")).toEqual(succeeded)
  })

  it("ends the stream with stream.error and fixed text when the Courier cannot be followed", async () => {
    state.settled = {
      ok: false,
      reason: "unreachable",
      error: "HiveMind Courier is not reachable",
      status: null,
      code: "unreachable",
    }
    const response = await get(JOB_ID, "text/event-stream")
    const parser = createSseParser()
    const messages = [...parser.pushBytes(new Uint8Array(await response.arrayBuffer())), ...parser.finish()]
    expect(messages.map((message) => message.event)).toEqual(["stream.error"])
    expect(JSON.parse(messages[0]?.data ?? "{}")).toEqual({
      code: "courier_unavailable",
      message: "HiveMind Courier is not reachable",
    })
  })

  it("answers 404 job_not_found for a job this deployment's Courier does not hold (IDOR negative control)", async () => {
    const response = await get(UNKNOWN_JOB_ID)
    expect(response.status).toBe(404)
    expect(await codeOf(response)).toBe("job_not_found")
  })

  it("answers 503 courier_not_configured with no-store when this deployment has no Courier", async () => {
    state.courierConfigured = false
    const response = await get(JOB_ID)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await codeOf(response)).toBe("courier_not_configured")
    expect(state.lookups).toEqual([JOB_ID])
  })

  it("answers 400 for a malformed job id without asking the Courier", async () => {
    const response = await get("not-a-job")
    expect(response.status).toBe(400)
    expect(await codeOf(response)).toBe("invalid_request")
    expect(state.lookups).toHaveLength(0)
  })

  it("answers 401 before anything else and 403 for a non-operator or a missing edition", async () => {
    state.authenticated = false
    expect((await get(JOB_ID)).status).toBe(401)
    state.authenticated = true
    state.operatorAllowed = false
    const forbidden = await get(JOB_ID)
    expect(forbidden.status).toBe(403)
    state.operatorAllowed = true
    state.editionInstalled = false
    const unlicensed = await get(JOB_ID)
    expect(unlicensed.status).toBe(403)
    expect(await codeOf(unlicensed)).toBe("license_required")
    expect(state.lookups).toHaveLength(0)
  })

  it("is a safe read that needs no CSRF token, while writes to the path do", () => {
    expect(requiresCsrfCheck(path(JOB_ID), "GET")).toBe(false)
    expect(requiresCsrfCheck(path(JOB_ID), "POST")).toBe(true)
  })
})
