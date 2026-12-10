import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualEnv from "#runtime-env"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ACTOR_UUID = "d0000000-0000-4000-8000-00000000000a"
const CSRF = "c".repeat(64)

type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: { csrfToken: string } | null }

let authResult: Auth
let authFailure: ApiError | null
let actorUuid: string | null
let consoleUrl: string | undefined
let inserted: Record<string, unknown>[]
let audits: Array<Record<string, unknown>>

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: consoleUrl }) }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => actorUuid }))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options: Record<string, unknown>) =>
    void audits.push(options),
}))
mock.module("#lib/server/enrollment/enrollment-key.ts", () => ({
  sealEnrollmentKey: async (_tenant: string, _id: string, key: Uint8Array) => `ek2:sealed:${key.length}`,
}))

let deviceCounts: Map<string, number>
let countedFor: Array<{ tenantId: string; tokenIds: readonly string[] }>

mock.module("#lib/server/enrollment/token-lifecycle.ts", () => ({
  deviceCountsByToken: async (tenantId: string, tokenIds: readonly string[]) => {
    countedFor.push({ tenantId, tokenIds })
    return deviceCounts
  },
}))

function row(values: Record<string, unknown>) {
  return {
    activationCount: 0,
    revoked: false,
    usageAlertedAt: null,
    createdByEmail: null,
    ...values,
    createdAt: values.createdAt ?? new Date(0),
    updatedAt: values.updatedAt ?? new Date(0),
  }
}

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values)
        return { returning: async () => [row(values)] }
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: async () => inserted.map((values) => row({ ...values, tenantId: values.tenantId })),
        }),
      }),
    }),
  }),
}))

const { GET, POST } = await import("./+server")

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST({
    request: new Request("https://console.example.com/api/v1/enrollments", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  } as never)
}

const LINK = { tokenClass: "link", label: "Laptop for Sam" }
const BULK = { tokenClass: "bulk", label: "MDM wave 1", maxActivations: 200, expiresInHours: 720, hourlyCap: 50 }

beforeEach(() => {
  authResult = {
    tenantId: TENANT,
    userId: "local:admin@example.test",
    email: "admin@example.test",
    roles: ["admin"],
    session: null,
  }
  authFailure = null
  actorUuid = ACTOR_UUID
  consoleUrl = "https://Console.Example.com:443/"
  inserted = []
  audits = []
  deviceCounts = new Map()
  countedFor = []
})

afterAll(() => mock.restore())

describe("POST /api/v1/enrollments", () => {
  it("creates a link token that is single use, expires in ten minutes and is shown once", async () => {
    const before = Date.now()
    const res = await post(LINK)
    expect(res.status).toBe(201)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const { data } = await res.json()
    const parsed = EnrollmentProtocol.parseToken(data.token)
    expect(parsed?.tokenId).toBe(data.id)
    expect(data.enrollmentLink).toBe(
      `ellmgate://enroll?console=${encodeURIComponent("https://console.example.com")}#token=${data.token}`,
    )
    expect(data.tokenClass).toBe("link")
    expect(data.maxActivations).toBe(1)
    expect(data.hourlyCap).toBeNull()
    const expires = new Date(data.expiresAt).getTime()
    expect(expires - before).toBeLessThanOrEqual(600_000 + 5_000)
    expect(expires - before).toBeGreaterThanOrEqual(600_000 - 5_000)
    expect(inserted[0]?.enrollmentKeyEnc).toBe("ek2:sealed:32")
    expect(JSON.stringify(inserted[0])).not.toContain(parsed?.secret ?? "missing")
    expect(inserted[0]?.createdBy).toBe(ACTOR_UUID)
    expect(audits[0]).toMatchObject({ action: "enrollment_token_create", resource: "enrollment_token" })
    expect(JSON.stringify(audits)).not.toContain(data.token)
  })

  it("creates a bulk token with its expiry, activation limit and hourly cap", async () => {
    const res = await post(BULK)
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(data).toMatchObject({ tokenClass: "bulk", maxActivations: 200, hourlyCap: 50, deviceCount: 0 })
  })

  it("stores a MAK requirement on the token, optional by default, and audits it", async () => {
    const optional = await (await post(BULK)).json()
    expect(optional.data.makRequirement).toBe("optional")
    expect(inserted[0]?.makRequirement).toBe("optional")
    const required = await (await post({ ...BULK, makRequirement: "required" })).json()
    expect(required.data.makRequirement).toBe("required")
    expect(inserted[1]?.makRequirement).toBe("required")
    expect(audits[1]).toMatchObject({ details: { tokenClass: "bulk" } })
    const change = (audits[1]?.details as { change: { fields: string[]; masked: string[] } }).change
    expect(change.fields).toEqual(expect.arrayContaining(["makRequirement", "maxActivations", "enrollmentKey"]))
    expect(change.masked).toEqual(expect.arrayContaining(["enrollmentKey"]))
    expect(JSON.stringify(audits[1])).not.toContain("required")
    expect((await post({ ...BULK, makRequirement: "sometimes" })).status).toBe(400)
  })

  it("rejects an unlimited or non-expiring token and an unknown class", async () => {
    for (const body of [
      { ...BULK, expiresInHours: 2161 },
      { ...BULK, maxActivations: 0 },
      { tokenClass: "bulk", label: "x", maxActivations: 10, hourlyCap: 5 },
      { label: "legacy", maxActivations: 0 },
      { tokenClass: "legacy", label: "x" },
      { ...LINK, label: "<script>".repeat(40) },
    ]) {
      expect((await post(body)).status).toBe(400)
    }
    expect(inserted).toEqual([])
  })

  it("requires authentication and the admin permission", async () => {
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await post(LINK)).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await post(LINK)).status).toBe(403)
    expect(inserted).toEqual([])
  })

  it("enforces CSRF for browser sessions", async () => {
    authResult = { ...authResult, session: { csrfToken: CSRF } }
    expect((await post(LINK)).status).toBe(403)
    expect((await post(LINK, { "x-csrf-token": "wrong" })).status).toBe(403)
    expect(inserted).toEqual([])
    expect((await post(LINK, { "x-csrf-token": CSRF })).status).toBe(201)
  })

  it("refuses when the administrator has no user record in the tenant", async () => {
    actorUuid = null
    expect((await post(LINK)).status).toBe(409)
    expect(inserted).toEqual([])
  })

  it("refuses to mint a token when the console URL is not configured", async () => {
    consoleUrl = undefined
    expect((await post(LINK)).status).toBe(503)
    consoleUrl = "ftp://console.example.com"
    expect((await post(LINK)).status).toBe(503)
    expect(inserted).toEqual([])
  })
})

function list(query = ""): Promise<Response> {
  const request = new Request(`https://console.example.com/api/v1/enrollments${query}`)
  return GET({ request, url: new URL(request.url) } as never)
}

describe("GET /api/v1/enrollments", () => {
  it("answers a paged list and refuses offsets and out-of-range limits", async () => {
    await post(LINK)
    const body = (await (await list("?limit=1")).json()) as { data: unknown[]; nextCursor: string | null }
    expect(body.data).toHaveLength(1)
    expect(body).toHaveProperty("nextCursor")
    expect((await list("?offset=5")).status).toBe(400)
    expect((await list("?limit=0")).status).toBe(400)
    expect((await list("?cursor=not*valid")).status).toBe(400)
  })

  it("lists tokens without any secret or sealed key", async () => {
    await post(LINK)
    const res = await list()
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain("ek2:")
    expect(text).not.toContain("egt_")
    expect(JSON.parse(text).data[0]).toMatchObject({ tokenClass: "link", label: "Laptop for Sam", deviceCount: 0 })
  })

  it("reports how many devices each listed token enrolled, counted in the caller's tenant", async () => {
    await post(LINK)
    const id = String(inserted[0]?.id)
    deviceCounts = new Map([[id, 4]])
    const body = (await (await list()).json()) as { data: Array<{ id: string; deviceCount: number }> }
    expect(body.data[0]).toMatchObject({ id, deviceCount: 4 })
    expect(countedFor).toEqual([{ tenantId: TENANT, tokenIds: [id] }])
  })

  it("requires the admin permission", async () => {
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    const res = await list()
    expect(res.status).toBe(403)
  })
})
