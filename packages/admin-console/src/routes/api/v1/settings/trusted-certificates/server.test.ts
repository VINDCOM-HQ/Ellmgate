import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { TrustedCaRejected } from "#lib/server/trusted-ca-rejection.ts"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "@vindcom/platform-core/testing/test-pki"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const CSRF = "csrf-token-value"
const ADMIN_UUID = "c0000000-0000-4000-8000-000000000003"
const AUTHORITY = await createCertificateAuthority("Bank Inspection Root")
const PEM = AUTHORITY.certPem
const LEAF = await issueLeafCertificate({
  name: "proxy.corp.example",
  issuer: AUTHORITY,
  subjectAltNames: [{ type: "dns", value: "proxy.corp.example" }],
  validity: validFor(24 * 60 * 60 * 1000),
})

type AuthMode = "ok" | "unauthenticated" | "forbidden"
const state = { auth: "ok" as AuthMode, session: true, saveError: null as ApiError | null }
const saved: Array<{ tenantId: string; certificates: string[]; updatedBy?: string | null }> = []
const audits: Array<Record<string, unknown>> = []
const published: Array<{ tenantId: string; source: string }> = []

const SUMMARY = {
  subject: "CN=Bank Inspection Root",
  issuer: "CN=Bank Inspection Root",
  fingerprintSha256: "AA:BB",
  notBefore: "2026-01-01T00:00:00.000Z",
  notAfter: "2030-01-01T00:00:00.000Z",
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (state.auth === "unauthenticated") throw new ApiError(401, "Authentication failed")
    if (state.auth === "forbidden") throw new ApiError(403, "Insufficient permissions")
    return {
      tenantId: TENANT,
      userId: "admin-sub",
      email: "admin@example.com",
      roles: [],
      session: state.session ? { id: "s", csrfToken: CSRF } : null,
    }
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.method === "GET") return
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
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

mock.module("#lib/server/network-trust-settings.ts", () => ({
  loadTrustedCertificates: async () => ({
    certificates: [{ pem: PEM, summary: SUMMARY, usable: true }],
    updatedAt: "2026-10-26T00:00:00.000Z",
  }),
  saveTrustedCertificates: async (tenantId: string, update: { certificates: string[] }, updatedBy: string | null) => {
    if (state.saveError) throw state.saveError
    saved.push({ tenantId, certificates: update.certificates, updatedBy })
    return {
      before: [],
      after: {
        certificates: update.certificates.map((pem) => ({ pem, summary: SUMMARY, usable: true })),
        updatedAt: "2026-10-26T01:00:00.000Z",
      },
    }
  },
}))

const { GET, PUT } = await import("./+server")

function put(body: unknown, options: { csrf?: string | null } = {}): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" })
  const csrf = options.csrf === undefined ? CSRF : options.csrf
  if (csrf) headers.set("x-csrf-token", csrf)
  return PUT({
    request: new Request("https://console.example.com/api/v1/settings/trusted-certificates", {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    }),
  } as never)
}

function get(): Promise<Response> {
  return GET({ request: new Request("https://console.example.com/api/v1/settings/trusted-certificates") } as never)
}

describe("/api/v1/settings/trusted-certificates", () => {
  beforeEach(() => {
    state.auth = "ok"
    state.session = true
    state.saveError = null
    saved.length = 0
    audits.length = 0
    published.length = 0
  })

  test("returns 401 and 403 before touching the store", async () => {
    state.auth = "unauthenticated"
    expect((await get()).status).toBe(401)
    expect((await put({ certificates: [PEM] })).status).toBe(401)
    state.auth = "forbidden"
    expect((await get()).status).toBe(403)
    expect((await put({ certificates: [PEM] })).status).toBe(403)
    expect(saved).toHaveLength(0)
  })

  test("refuses a cookie-session write without the CSRF token", async () => {
    expect((await put({ certificates: [PEM] }, { csrf: null })).status).toBe(403)
    expect(saved).toHaveLength(0)
  })

  test("serves the authorities with summaries and no-store", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.certificates[0].summary.subject).toBe("CN=Bank Inspection Root")
  })

  test("saves for the caller's tenant, audits fingerprints and tells agents to refetch", async () => {
    const response = await put({ certificates: [PEM.replaceAll("\n", "\r\n")] })
    expect(response.status).toBe(200)
    expect(saved).toEqual([{ tenantId: TENANT, certificates: [PEM], updatedBy: ADMIN_UUID }])
    expect(audits[0]).toMatchObject({
      resource: "trusted_certificates",
      resourceId: TENANT,
      action: "trusted_certificates.updated",
      details: { change: { v: 1, fields: ["certificates"], masked: [] } },
    })
    expect(JSON.stringify(audits[0])).not.toContain(PEM.split("\n")[1] ?? "")
    expect(published).toEqual([{ tenantId: TENANT, source: "trusted-certificates" }])
  })

  test("rejects malformed bodies and a tenant in the body", async () => {
    for (const body of [
      { certificates: [PEM], tenantId: "b0000000-0000-4000-8000-000000000002" },
      { certificates: PEM },
      {},
    ]) {
      expect((await put(body)).status).toBe(400)
    }
    expect(saved).toHaveLength(0)
  })

  test("refuses unusable certificates with a stable code and the certificate index", async () => {
    const cases: Array<[unknown, string, number | null]> = [
      [{ certificates: ["hello"] }, "ca_unparseable", 0],
      [{ certificates: [PEM, LEAF.certPem] }, "ca_not_ca", 1],
      [{ certificates: ["A".repeat(20_000)] }, "ca_too_large", 0],
      [{ certificates: Array.from({ length: 11 }, () => PEM) }, "ca_too_many", null],
    ]
    for (const [body, code, index] of cases) {
      const response = await put(body)
      expect(response.status).toBe(400)
      const refused = (await response.json()) as { error: Record<string, unknown> }
      expect(refused.error).toMatchObject({ code, message: "Certificate authority rejected", details: { index } })
    }
    expect(saved).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })

  test("passes the store's certificate refusal through with its code and index", async () => {
    state.saveError = new TrustedCaRejected("ca_expired", 0)
    const response = await put({ certificates: [PEM] })
    expect(response.status).toBe(400)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("ca_expired")
    const body = (await response.json()) as { error: Record<string, unknown> }
    expect(body.error).toMatchObject({
      code: "ca_expired",
      message: "Certificate authority rejected",
      status: 400,
      details: { index: 0 },
    })
    expect(audits).toHaveLength(0)
    expect(published).toHaveLength(0)
  })

  test("allows clearing every authority", async () => {
    expect((await put({ certificates: [] })).status).toBe(200)
    expect(saved).toEqual([{ tenantId: TENANT, certificates: [], updatedBy: ADMIN_UUID }])
  })
})
