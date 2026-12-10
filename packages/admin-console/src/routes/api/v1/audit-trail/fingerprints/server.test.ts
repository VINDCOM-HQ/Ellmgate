import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"
const CSRF = "csrf-token-value"
const KEYS: AuditFingerprint.Key[] = [
  { version: 2, material: new Uint8Array(32).fill(2) },
  { version: 1, material: new Uint8Array(32).fill(1) },
]

type AuthMode = "ok" | "unauthenticated" | "forbidden"

const state = { auth: "ok" as AuthMode, session: true, nextVersion: 3, allowLookup: true, licensed: true }
const limited: Array<{ tenantId: string; subject: string }> = []
const required: unknown[] = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []
const rotations: Array<{ tenantId: string; createdBy: string | null }> = []

function authContext() {
  if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
  if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
  return {
    tenantId: TENANT,
    userId: "admin-sub",
    email: "admin@example.com",
    roles: [],
    session: state.session ? { id: "s", csrfToken: CSRF } : null,
  }
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: unknown) => {
    required.push(permission)
    return authContext()
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/department-auth.ts", () => ({
  requireAnyPermission: async (_request: Request, permissions: unknown) => {
    required.push(permissions)
    return authContext()
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: ADMIN_UUID,
    auditId: ADMIN_UUID,
    email: "admin@example.com",
    authSource: "oidc",
    isOwner: false,
  }),
}))

mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => {
    if (!state.licensed) throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
  },
}))

mock.module("#lib/server/audit-fingerprint-lookup-limit.ts", () => ({
  FINGERPRINT_LOOKUP_RETRY_AFTER_SECONDS: 60,
  allowFingerprintLookup: async (tenantId: string, subject: string) => {
    limited.push({ tenantId, subject })
    return state.allowLookup
  },
}))

mock.module("#lib/server/audit-fingerprint-keys.ts", () => ({
  auditFingerprintKeys: async () => KEYS,
  auditFingerprintKeyVersions: async () => [
    { version: 2, createdAt: "2026-12-01T00:00:00.000Z" },
    { version: 1, createdAt: "2026-11-01T00:00:00.000Z" },
  ],
  rotateAuditFingerprintKey: async (tenantId: string, createdBy: string | null) => {
    rotations.push({ tenantId, createdBy })
    return state.nextVersion
  },
}))

const lookup = await import("./+server")
const keys = await import("../fingerprint-keys/+server")

type Handler = (event: { request: Request }) => Promise<Response>

function call(handler: unknown, request: Request): Promise<Response> {
  return (handler as Handler)({ request })
}

function lookupRequest(body: unknown, csrf: string | null = CSRF): Request {
  return new Request("http://console.test/api/v1/audit-trail/fingerprints", {
    method: "POST",
    headers: { "content-type": "application/json", ...(csrf ? { "x-csrf-token": csrf } : {}) },
    body: JSON.stringify(body),
  })
}

function keysRequest(method: "GET" | "POST", csrf: string | null = CSRF): Request {
  return new Request("http://console.test/api/v1/audit-trail/fingerprint-keys", {
    method,
    headers: csrf ? { "x-csrf-token": csrf } : {},
  })
}

beforeEach(() => {
  state.auth = "ok"
  state.session = true
  state.allowLookup = true
  state.licensed = true
  limited.length = 0
  required.length = 0
  audits.length = 0
  published.length = 0
  rotations.length = 0
})

describe("POST /api/v1/audit-trail/fingerprints", () => {
  test("returns a fingerprint for every key version and the legacy form, and audits the count only", async () => {
    const res = await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["git push origin main"] }))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = (await res.json()) as { data: { fingerprints: string[] } }
    expect(body.data.fingerprints).toEqual(AuditFingerprint.candidates("pattern", KEYS, ["git push origin main"]))
    expect(body.data.fingerprints[0]).toBe(
      AuditFingerprint.pattern(AuditFingerprint.purposeKey(KEYS[0] as AuditFingerprint.Key, "pattern"), [
        "git push origin main",
      ]),
    )
    expect(body.data.fingerprints[0]).toStartWith("hkdf-hmac-sha256:v2:")
    expect(limited).toEqual([{ tenantId: TENANT, subject: "admin-sub" }])
    expect(required).toEqual([["view_audit_trail"]])
    expect(audits).toEqual([
      {
        status: 200,
        resource: "audit_trail",
        action: "audit_trail.fingerprint_lookup",
        details: { kind: "pattern", valueCount: 1, keyVersions: [2, 1] },
      },
    ])
    expect(JSON.stringify(audits)).not.toContain("git push")
  })

  test("fingerprints each attempted username separately", async () => {
    const res = await call(lookup.POST, lookupRequest({ kind: "username", values: ["Alice@Example.com"] }))
    const body = (await res.json()) as { data: { fingerprints: string[] } }
    const usernameKey = AuditFingerprint.purposeKey(KEYS[1] as AuditFingerprint.Key, "username")
    expect(body.data.fingerprints).toContain(AuditFingerprint.username(usernameKey, "alice@example.com"))
    expect(body.data.fingerprints).toContain(
      AuditFingerprint.keyedUsernameV1(KEYS[1] as AuditFingerprint.Key, "alice@example.com"),
    )
    expect(body.data.fingerprints).toContain(AuditFingerprint.legacyUsername("alice@example.com"))
  })

  test("refuses an unknown kind, an empty list, too many values and extra fields", async () => {
    const tooMany = Array.from({ length: AuditFingerprint.MAX_VALUES + 1 }, (_, index) => `v${index}`)
    for (const body of [
      { kind: "command", values: ["x"] },
      { kind: "pattern", values: [] },
      { kind: "pattern", values: tooMany },
      { kind: "pattern", values: ["x"], extra: true },
      { kind: "pattern", values: ["a\0b"] },
      { kind: "pattern", values: [`a${String.fromCharCode(0x1e)}b`] },
    ]) {
      const res = await call(lookup.POST, lookupRequest(body))
      expect(res.status).toBe(400)
    }
    expect(audits).toEqual([])
  })

  test("refuses a caller over the per-user lookup limit with 429 and computes nothing", async () => {
    state.allowLookup = false
    const res = await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["git push origin main"] }))
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("60")
    expect(audits).toEqual([])
  })

  test("refuses a cookie session without the CSRF token", async () => {
    const res = await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["x"] }, null))
    expect(res.status).toBe(403)
    expect(audits).toEqual([])
  })

  test("refuses callers who cannot view the audit trail", async () => {
    state.auth = "unauthenticated"
    expect((await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["x"] }))).status).toBe(401)
    state.auth = "forbidden"
    expect((await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["x"] }))).status).toBe(403)
    expect(audits).toEqual([])
  })
})

describe("audit fingerprints are Enterprise", () => {
  test("a lookup without the auditTrail licence answers the licence 403 and computes nothing", async () => {
    state.licensed = false
    const res = await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["git push origin main"] }))
    expect(res.status).toBe(403)
    expect(JSON.stringify(await res.json())).toContain("license_required")
    expect(limited).toEqual([])
    expect(audits).toEqual([])
  })

  test("listing and rotating keys without the licence answer the licence 403 and change nothing", async () => {
    state.licensed = false
    expect((await call(keys.GET, keysRequest("GET"))).status).toBe(403)
    expect((await call(keys.POST, keysRequest("POST"))).status).toBe(403)
    expect(rotations).toEqual([])
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  test("the licence is checked after the caller is authenticated and authorised", async () => {
    state.licensed = false
    state.auth = "unauthenticated"
    expect((await call(lookup.POST, lookupRequest({ kind: "pattern", values: ["x"] }))).status).toBe(401)
    state.auth = "forbidden"
    expect((await call(keys.GET, keysRequest("GET"))).status).toBe(403)
    expect(audits).toEqual([])
  })
})

describe("/api/v1/audit-trail/fingerprint-keys", () => {
  test("lists key versions without any key material", async () => {
    const res = await call(keys.GET, keysRequest("GET"))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({
      data: [
        { version: 2, createdAt: "2026-12-01T00:00:00.000Z" },
        { version: 1, createdAt: "2026-11-01T00:00:00.000Z" },
      ],
    })
    expect(required).toEqual(["manage_security"])
  })

  test("rotation creates the next version, audits it and tells agents to refetch their config", async () => {
    const res = await call(keys.POST, keysRequest("POST"))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ data: { version: 3 } })
    expect(rotations).toEqual([{ tenantId: TENANT, createdBy: ADMIN_UUID }])
    expect(audits).toEqual([
      {
        status: 201,
        resource: "audit_fingerprint_key",
        action: "audit_trail.fingerprint_key_rotated",
        resourceId: undefined,
        route: undefined,
        forceLog: true,
        details: { version: 3, change: { v: 1, fields: ["key"], masked: ["key"] } },
      },
    ])
    expect(published).toEqual([{ tenantId: TENANT, source: "audit-fingerprint-key" }])
  })

  test("rotation needs the CSRF token and manage_security", async () => {
    expect((await call(keys.POST, keysRequest("POST", null))).status).toBe(403)
    state.auth = "forbidden"
    expect((await call(keys.POST, keysRequest("POST"))).status).toBe(403)
    state.auth = "unauthenticated"
    expect((await call(keys.GET, keysRequest("GET"))).status).toBe(401)
    expect(rotations).toEqual([])
    expect(audits).toEqual([])
  })
})
