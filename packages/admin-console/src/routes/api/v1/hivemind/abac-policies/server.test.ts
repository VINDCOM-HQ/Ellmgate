import { beforeEach, describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  ADMIN_USER,
  HOME_TENANT,
  POLICY_ID,
  installAbacPolicyRouteMocks,
  jsonRequest,
  resetRouteState,
  routeState,
  type ErrorEnvelope,
} from "#lib/server/hivemind-abac-policies.test-support.ts"

installAbacPolicyRouteMocks()

const { GET, POST } = await import("./+server")

const PATH = "/api/v1/hivemind/abac-policies"
const CREATE = {
  entityType: "abac_department",
  reason: "create finance",
  policyVersion: "pv-1",
  payload: { departmentKey: "finance", displayName: "Finance" },
}

function post(body: unknown): Promise<Response> {
  return POST({ request: jsonRequest(PATH, "POST", body) } as never) as Promise<Response>
}

function lookup(query: string): Promise<Response> {
  const request = jsonRequest(`${PATH}?${query}`, "GET")
  return GET({ request, url: new URL(request.url) } as never) as Promise<Response>
}

describe("POST /api/v1/hivemind/abac-policies", () => {
  beforeEach(resetRouteState)

  it("creates a policy with the server-derived operator and answers 201 with Location", async () => {
    const res = await post({ ...CREATE, tenantId: "forged-tenant" })
    expect(res.status).toBe(201)
    expect(res.headers.get("location")).toBe(`${PATH}/${POLICY_ID}`)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(["data"])
    expect(body.data).toMatchObject({ id: POLICY_ID, entityType: "abac_department", status: "active" })
    expect(routeState.calls[0]?.operator).toMatchObject({ tenantId: HOME_TENANT, actorId: ADMIN_USER })
    expect(routeState.audits).toEqual([
      expect.objectContaining({ status: 201, options: expect.objectContaining({ action: "abac_policy.create" }) }),
    ])
  })

  it("answers 200 without Location when the natural key already existed", async () => {
    routeState.createReplaces = true
    const res = await post(CREATE)
    expect(res.status).toBe(200)
    expect(res.headers.get("location")).toBeNull()
    expect(routeState.audits[0]?.status).toBe(200)
  })

  it("answers 400 invalid_request with field issues and does not audit", async () => {
    const res = await post({ ...CREATE, reason: "" })
    expect(res.status).toBe(400)
    const body = (await res.json()) as ErrorEnvelope
    expect(body.error.code).toBe("invalid_request")
    expect(body.error.details?.issues?.map((issue) => issue.path)).toEqual(["reason"])
    expect(routeState.audits).toHaveLength(0)
  })

  it("refuses a body that is not a JSON object before calling the module", async () => {
    const res = await post(["create"])
    expect(res.status).toBe(400)
    expect(routeState.calls).toHaveLength(0)
  })

  it("answers 401 to an unauthenticated caller without loading or disclosing the edition", async () => {
    routeState.authenticated = false
    routeState.editionInstalled = false
    const res = await post(CREATE)
    expect(res.status).toBe(401)
    expect(routeState.moduleLoads).toBe(0)
    expect(routeState.calls).toHaveLength(0)
  })

  it("answers 403 to a caller who is not a HiveMind operator", async () => {
    routeState.operatorAllowed = false
    const res = await post(CREATE)
    expect(res.status).toBe(403)
    expect(routeState.calls).toHaveLength(0)
  })

  it("answers 403 license_required without the Enterprise package", async () => {
    routeState.editionInstalled = false
    const res = await post(CREATE)
    expect(res.status).toBe(403)
    const body = (await res.json()) as ErrorEnvelope
    expect(body.error.code).toBe("license_required")
    expect(body.error.message).not.toMatch(/node_modules|[\\/]src[\\/]|ee[\\/]/)
  })
})

describe("GET /api/v1/hivemind/abac-policies", () => {
  beforeEach(resetRouteState)

  it("looks up a policy by natural key and answers a list envelope", async () => {
    const res = await lookup("entityType=abac_department&departmentKey=finance")
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: [{ id: POLICY_ID, entityType: "abac_department", status: "active", policyVersion: "pv-1" }],
      nextCursor: null,
    })
    expect(routeState.calls[0]?.args).toEqual([{ entityType: "abac_department", departmentKey: "finance" }])
    expect(routeState.audits).toHaveLength(0)
  })

  it("answers 400 with issues for an invalid lookup", async () => {
    const res = await lookup("departmentKey=finance")
    expect(res.status).toBe(400)
    expect(((await res.json()) as ErrorEnvelope).error.details?.issues?.[0]?.path).toBe("entityType")
  })

  it("answers 400 to a repeated query parameter", async () => {
    const res = await lookup("entityType=abac_department&departmentKey=a&departmentKey=b")
    expect(res.status).toBe(400)
    expect(routeState.calls[0]?.args).toEqual([{ entityType: "abac_department", departmentKey: ["a", "b"] }])
  })

  it("answers 401 and 403 before any lookup", async () => {
    routeState.authenticated = false
    expect((await lookup("entityType=abac_department&departmentKey=f")).status).toBe(401)
    routeState.authenticated = true
    routeState.operatorAllowed = false
    expect((await lookup("entityType=abac_department&departmentKey=f")).status).toBe(403)
    expect(routeState.calls).toHaveLength(0)
  })
})

describe("/api/v1/hivemind/abac-policies CSRF guard", () => {
  it("requires a CSRF token for POST and not for GET", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
    expect(requiresCsrfCheck(PATH, "GET")).toBe(false)
  })
})
