import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import type {
  CanaryTokenView,
  SecurityPoliciesConsoleModule,
} from "@vindcom/platform-core/enterprise-contracts/security-policies"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const TOKEN_ID = "c0000000-0000-4000-8000-000000000001"
const FOREIGN_ID = "c0000000-0000-4000-8000-0000000000ff"
const VALUE = "egc_abcdefghijklmnopqrstuvwxyz"

type AuthOutcome = "admin" | "unauthenticated" | "forbidden"

let authOutcome: AuthOutcome = "admin"
let features: License.Features = License.DEFAULT_FEATURES.enterprise
const roleRequests: unknown[] = []
const calls: Array<{ fn: string; tenantId: string; arg?: unknown }> = []
const audits: Array<Record<string, unknown>> = []

const token: CanaryTokenView = {
  id: TOKEN_ID,
  kind: "decoy",
  label: "HR share",
  status: "active",
  createdAt: "2026-11-28T00:00:00.000Z",
  retiredAt: null,
  lastTrippedAt: null,
  tripCount: 0,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => ({ tenantId: TENANT, userId: "u" }),
  requireRole: async (_request: Request, roles: unknown) => {
    roleRequests.push(roles)
    if (authOutcome === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authOutcome === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u" }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) {
      throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
    }
    return { features }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options ?? {})
  },
}))

mock.module("#lib/server/enterprise/hosts/canary-sealer.ts", () => ({
  createCanarySealer: () => ({ seal: async () => "sealed", open: async () => VALUE }),
}))

const fakeModule: Pick<
  SecurityPoliciesConsoleModule,
  "listCanaryTokens" | "createDecoyCanary" | "rotateSystemCanary" | "revealDecoyCanary" | "deleteCanaryToken"
> = {
  listCanaryTokens: async (tenantId) => {
    calls.push({ fn: "list", tenantId })
    return [token]
  },
  createDecoyCanary: async (tenantId, label) => {
    calls.push({ fn: "create", tenantId, arg: label })
    return { token: { ...token, label }, value: VALUE }
  },
  rotateSystemCanary: async (tenantId) => {
    calls.push({ fn: "rotate", tenantId })
    return { ...token, kind: "system", label: "System context" }
  },
  revealDecoyCanary: async (tenantId, id) => {
    calls.push({ fn: "reveal", tenantId, arg: id })
    return id === TOKEN_ID ? VALUE : null
  },
  deleteCanaryToken: async (tenantId, id) => {
    calls.push({ fn: "delete", tenantId, arg: id })
    if (id === FOREIGN_ID) return "not_found"
    if (id === "c0000000-0000-4000-8000-00000000000a") return "active_system"
    return "deleted"
  },
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadSecurityPolicies: async () => fakeModule,
}))

const collection = await import("./+server")
const rotations = await import("./rotations/+server")
const single = await import("./[id]/+server")
const reveal = await import("./[id]/value/+server")

const BASE = "http://localhost/api/v1/security-config/canary-tokens"

function list() {
  return collection.GET({ request: new Request(BASE) } as never)
}

function create(body: unknown) {
  return collection.POST({
    request: new Request(BASE, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)
}

function rotate() {
  return rotations.POST({ request: new Request(`${BASE}/rotations`, { method: "POST" }) } as never)
}

function remove(id: string) {
  return single.DELETE({ request: new Request(`${BASE}/${id}`, { method: "DELETE" }), params: { id } } as never)
}

function revealValue(id: string) {
  return reveal.GET({ request: new Request(`${BASE}/${id}/value`), params: { id } } as never)
}

describe("canary token management API", () => {
  beforeEach(() => {
    authOutcome = "admin"
    features = License.DEFAULT_FEATURES.enterprise
    roleRequests.length = 0
    calls.length = 0
    audits.length = 0
  })

  it("answers 401 to an unauthenticated caller on every route", async () => {
    authOutcome = "unauthenticated"
    for (const response of [await list(), await create({ label: "x" }), await rotate(), await remove(TOKEN_ID)]) {
      expect(response.status).toBe(401)
    }
    expect((await revealValue(TOKEN_ID)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it("answers 403 to a caller without the security role", async () => {
    authOutcome = "forbidden"
    expect((await create({ label: "x" })).status).toBe(403)
    expect((await revealValue(TOKEN_ID)).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("answers the licence 403 without security policies", async () => {
    features = License.DEFAULT_FEATURES.community
    const response = await list()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect((await rotate()).status).toBe(403)
    expect(calls).toEqual([])
  })

  it("lets a viewer list tokens without their values and never caches the list", async () => {
    const response = await list()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.data).toEqual([token])
    expect(JSON.stringify(body)).not.toContain(VALUE)
    expect(roleRequests[0]).toEqual(["manage_security", "view_configuration"])
  })

  it("creates a decoy for the caller's tenant, shows its value once and audits the label only", async () => {
    const response = await create({ label: "  HR share  " })
    expect(response.status).toBe(201)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.value).toBe(VALUE)
    expect(calls).toEqual([{ fn: "create", tenantId: TENANT, arg: "HR share" }])
    expect(audits).toEqual([
      expect.objectContaining({
        action: "canary_token.create",
        resource: "canary_token",
        resourceId: TOKEN_ID,
        details: expect.objectContaining({ kind: "decoy" }),
      }),
    ])
    const change = (audits[0]?.details as { change: { fields: string[]; masked: string[] } }).change
    expect(change.fields).toEqual(expect.arrayContaining(["label", "tokenValue"]))
    expect(change.masked).toContain("tokenValue")
    expect(JSON.stringify(audits)).not.toContain(VALUE)
    expect(JSON.stringify(audits)).not.toContain("HR share")
  })

  it("refuses a missing, oversized or control-character label", async () => {
    const refused = [
      {},
      { label: "" },
      { label: "x".repeat(101) },
      { label: "a\u0007b" },
      { label: "HR\u202eshare" },
      { label: "HR\u200bshare" },
      { label: "x", extra: 1 },
    ]
    for (const body of refused) {
      expect((await create(body)).status).toBe(400)
    }
    expect(calls).toEqual([])
  })

  it("rotates the system token and audits the rotation", async () => {
    const response = await rotate()
    expect(response.status).toBe(201)
    expect(calls).toEqual([{ fn: "rotate", tenantId: TENANT }])
    expect(audits[0]).toEqual(
      expect.objectContaining({
        action: "canary_token.rotate",
        details: expect.objectContaining({
          kind: "system",
          change: expect.objectContaining({ masked: ["tokenValue"] }),
        }),
      }),
    )
  })

  it("reveals a decoy value only to a security manager, audited and never cached", async () => {
    const response = await revealValue(TOKEN_ID)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.value).toBe(VALUE)
    expect(roleRequests[0]).toBe("manage_security")
    expect(audits).toEqual([expect.objectContaining({ action: "canary_token.reveal", forceLog: true })])
    expect(JSON.stringify(audits)).not.toContain(VALUE)
  })

  it("answers 404 for a token outside the caller's tenant, so no other row can be read or deleted", async () => {
    expect((await revealValue(FOREIGN_ID)).status).toBe(404)
    expect((await remove(FOREIGN_ID)).status).toBe(404)
    expect(calls.every((call) => call.tenantId === TENANT)).toBe(true)
    expect(audits).toEqual([])
  })

  it("refuses an id that is not a UUID before any lookup", async () => {
    expect((await revealValue("../x")).status).toBe(400)
    expect((await remove("1 OR 1=1")).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("refuses to delete the active system token and deletes anything else with an audit", async () => {
    expect((await remove("c0000000-0000-4000-8000-00000000000a")).status).toBe(409)
    expect((await remove(TOKEN_ID)).status).toBe(200)
    expect(audits).toEqual([expect.objectContaining({ action: "canary_token.delete", resourceId: TOKEN_ID })])
    const change = (audits[0]?.details as { change: { fields: string[] } }).change
    expect(change.fields).toEqual(expect.arrayContaining(["kind", "label", "status"]))
  })

  it("puts every change behind the CSRF check", () => {
    expect(requiresCsrfCheck("/api/v1/security-config/canary-tokens", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/security-config/canary-tokens/rotations", "POST")).toBe(true)
    expect(requiresCsrfCheck(`/api/v1/security-config/canary-tokens/${TOKEN_ID}`, "DELETE")).toBe(true)
  })
})
