import { beforeEach, describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  FOREIGN_POLICY_ID,
  HOME_TENANT,
  POLICY_ID,
  installAbacPolicyRouteMocks,
  jsonRequest,
  resetRouteState,
  routeState,
  type ErrorEnvelope,
} from "#lib/server/hivemind-abac-policies.test-support.ts"

installAbacPolicyRouteMocks()

const { GET, PATCH } = await import("./+server")

const UPDATE = {
  reason: "rename",
  policyVersion: "pv-2",
  payload: { departmentKey: "finance", displayName: "Finance and Risk" },
}

function path(id: string): string {
  return `/api/v1/hivemind/abac-policies/${id}`
}

function read(id: string): Promise<Response> {
  return GET({ request: jsonRequest(path(id), "GET"), params: { id } } as never) as Promise<Response>
}

function patch(id: string, body: unknown): Promise<Response> {
  return PATCH({ request: jsonRequest(path(id), "PATCH", body), params: { id } } as never) as Promise<Response>
}

describe("GET /api/v1/hivemind/abac-policies/{policyId}", () => {
  beforeEach(resetRouteState)

  it("answers the policy in a data envelope", async () => {
    const res = await read(POLICY_ID)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: { id: POLICY_ID, entityType: "abac_department", status: "active", policyVersion: "pv-1" },
    })
    expect(routeState.calls[0]?.operator.tenantId).toBe(HOME_TENANT)
  })

  it("answers 404 for a policy of another tenant (IDOR negative control) and 400 for a malformed id", async () => {
    const foreign = await read(FOREIGN_POLICY_ID)
    expect(foreign.status).toBe(404)
    expect(((await foreign.json()) as ErrorEnvelope).error.code).toBe("abac_policy_not_found")
    const malformed = await read("not-a-uuid")
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as ErrorEnvelope).error.details?.issues?.[0]?.path).toBe("policyId")
  })

  it("answers 401 and 403 before reading", async () => {
    routeState.authenticated = false
    expect((await read(POLICY_ID)).status).toBe(401)
    routeState.authenticated = true
    routeState.operatorAllowed = false
    expect((await read(POLICY_ID)).status).toBe(403)
    expect(routeState.calls).toHaveLength(0)
  })
})

describe("PATCH /api/v1/hivemind/abac-policies/{policyId}", () => {
  beforeEach(resetRouteState)

  it("updates the policy, answers 200 {data} and audits the change", async () => {
    const res = await patch(POLICY_ID, UPDATE)
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(["data"])
    expect(routeState.calls[0]?.args).toEqual([POLICY_ID, UPDATE])
    expect(routeState.audits).toEqual([
      expect.objectContaining({
        status: 200,
        options: expect.objectContaining({ action: "abac_policy.update", resourceId: POLICY_ID }),
      }),
    ])
  })

  it("answers 404 for another tenant's policy without auditing", async () => {
    expect((await patch(FOREIGN_POLICY_ID, UPDATE)).status).toBe(404)
    expect(routeState.audits).toHaveLength(0)
  })

  it("answers 400 with issues for an invalid body", async () => {
    const res = await patch(POLICY_ID, { ...UPDATE, reason: "" })
    expect(res.status).toBe(400)
    expect(((await res.json()) as ErrorEnvelope).error.details?.issues?.[0]?.path).toBe("reason")
  })

  it("answers 401 and 403 before writing", async () => {
    routeState.authenticated = false
    expect((await patch(POLICY_ID, UPDATE)).status).toBe(401)
    routeState.authenticated = true
    routeState.operatorAllowed = false
    expect((await patch(POLICY_ID, UPDATE)).status).toBe(403)
    expect(routeState.calls).toHaveLength(0)
  })

  it("requires a CSRF token for PATCH", () => {
    expect(requiresCsrfCheck(path(POLICY_ID), "PATCH")).toBe(true)
  })
})
