import { beforeEach, describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  FOREIGN_POLICY_ID,
  POLICY_ID,
  installAbacPolicyRouteMocks,
  jsonRequest,
  resetRouteState,
  routeState,
  type ErrorEnvelope,
} from "#lib/server/hivemind-abac-policies.test-support.ts"

installAbacPolicyRouteMocks()

const { POST } = await import("./+server")

const BODY = { reason: "policy review", policyVersion: "pv-2", confirmDestructive: true }

function path(id: string): string {
  return `/api/v1/hivemind/abac-policies/${id}/suspension`
}

function post(id: string, body: unknown): Promise<Response> {
  return POST({ request: jsonRequest(path(id), "POST", body), params: { id } } as never) as Promise<Response>
}

describe("POST /api/v1/hivemind/abac-policies/{policyId}/suspension", () => {
  beforeEach(resetRouteState)

  it("suspends the policy, answers 200 {data} and audits it", async () => {
    const res = await post(POLICY_ID, BODY)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe("suspended")
    expect(routeState.calls.map((call) => call.method)).toEqual(["suspend"])
    expect(routeState.audits[0]?.options).toMatchObject({ action: "abac_policy.suspend", resourceId: POLICY_ID })
  })

  it("answers 404 for another tenant's policy (IDOR negative control) without auditing", async () => {
    expect((await post(FOREIGN_POLICY_ID, BODY)).status).toBe(404)
    expect(routeState.audits).toHaveLength(0)
  })

  it("answers 400 with issues for an invalid body or id", async () => {
    const res = await post(POLICY_ID, { ...BODY, reason: "" })
    expect(res.status).toBe(400)
    expect(((await res.json()) as ErrorEnvelope).error.details?.issues?.[0]?.path).toBe("reason")
    expect((await post("not-a-uuid", BODY)).status).toBe(400)
  })

  it("answers 401 and 403 before writing", async () => {
    routeState.authenticated = false
    expect((await post(POLICY_ID, BODY)).status).toBe(401)
    routeState.authenticated = true
    routeState.operatorAllowed = false
    expect((await post(POLICY_ID, BODY)).status).toBe(403)
    expect(routeState.calls).toHaveLength(0)
  })

  it("requires a CSRF token", () => {
    expect(requiresCsrfCheck(path(POLICY_ID), "POST")).toBe(true)
  })
})
