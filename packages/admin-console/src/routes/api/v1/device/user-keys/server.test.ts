import { bindRequestClientAddress, requestClientAddress } from "#lib/server/client-address.ts"
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import type { RegisterFailure, RegisterOutcome } from "#lib/server/enrollment/user-key-register-service.ts"

const TENANT = "11111111-1111-4111-8111-111111111111"
const USER = "a1111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const SUBJECT = "idp-subject-a"
const BEARER = "eyJhbGciOiJSUzI1NiJ9.payload.signature"

let authFailure: ApiError | null
let provisioned: { id: string; suspendedAt: Date | null } | undefined
let outcome: RegisterOutcome
let limits: Record<string, boolean>
const consumed: Array<Record<string, unknown>> = []
const calls: Array<{ caller: Record<string, unknown>; body: Record<string, unknown> }> = []
const failures: Array<Record<string, unknown>> = []
const logs: Array<Record<string, unknown>> = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authFailure) throw authFailure
    return { tenantId: TENANT, userId: SUBJECT, email: "a@example.test", roles: [], session: null }
  },
}))
const provisionCalls: Array<Record<string, unknown>> = []
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => provisioned,
  provisionAgentCaller: async (tenantId: string, caller: Record<string, unknown>) => {
    provisionCalls.push({ tenantId, ...caller })
    return { id: USER, suspendedAt: null }
  },
}))
mock.module("#lib/server/enrollment/user-key-register-service.ts", () => ({
  registerUserKey: async (_deps: unknown, body: Record<string, unknown>, caller: Record<string, unknown>) => {
    calls.push({ caller, body })
    return outcome
  },
}))
mock.module("#lib/server/enrollment/user-key-deps.ts", () => ({ registerDeps: () => ({}) }))
mock.module("#lib/server/enrollment/user-key-failure-audit.ts", () => ({
  recordUserKeyFailure: async (input: Record<string, unknown>) => void failures.push(input),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: requestClientAddress,
  allowEnrollmentRequest: async (_action: string, keys: Record<string, unknown>) => {
    consumed.push(keys)
    const bucket = Object.keys(keys).find((key) => key !== "global") ?? "global"
    return limits[bucket] ?? true
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: (_m: string, context: Record<string, unknown>) => logs.push(context),
    warn: (_m: string, context: Record<string, unknown>) => logs.push(context),
    error: (_m: string, context: Record<string, unknown>) => logs.push(context),
    debug: () => {},
  },
}))

const { POST } = await import("./+server")

const validBody = {
  v: 1,
  consoleUrl: "https://console.example.com",
  enrollmentId: ENROLLMENT,
  userKeyPub: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  osAccount: "A".repeat(43),
  ts: 1_800_000_000,
  nonce: "AAAAAAAAAAAAAAAAAAAAAA",
  proof: "A".repeat(86),
  reported: { platform: "windows" },
}

function call(body: unknown = validBody, headers: Record<string, string> = { authorization: `Bearer ${BEARER}` }) {
  const request = new Request("https://console.example.com/api/v1/device/user-keys", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  bindRequestClientAddress(request, "203.0.113.4")
  return POST({
    request,
  } as never)
}

function refused(status: 401 | 403 | 409 | 429 | 503, reason: RegisterFailure): RegisterOutcome {
  return {
    kind: "refused",
    status,
    reason,
    activationTenantId: TENANT,
    activationId: ENROLLMENT,
    keyThumbprint: "K".repeat(43),
  }
}

beforeEach(() => {
  authFailure = null
  provisioned = { id: USER, suspendedAt: null }
  outcome = {
    kind: "registered",
    userKeyId: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    activationId: ENROLLMENT,
    binding: "asserted",
    supersedes: null,
    keyThumbprint: "K".repeat(43),
    rawBody: '{"v":1}',
    signature: "envelope.signature",
  }
  limits = {}
  provisionCalls.length = 0
  consumed.length = 0
  calls.length = 0
  failures.length = 0
  logs.length = 0
})

afterAll(() => mock.restore())

describe("POST /api/v1/device/user-keys", () => {
  test("registers with the subject and provisioned user taken from the bearer, never the body", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("envelope.signature")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(calls[0]?.caller).toEqual({
      tenantId: TENANT,
      subject: SUBJECT,
      user: { kind: "existing", id: USER },
      bearer: BEARER,
      clientAddress: "203.0.113.4",
    })
  })

  test("a body naming a user is invalid input", async () => {
    expect((await call({ ...validBody, userId: USER })).status).toBe(400)
    expect(calls).toEqual([])
  })

  test("401 without a bearer, including for a browser session, and when the bearer is refused", async () => {
    const missing = await call(validBody, {})
    expect(missing.status).toBe(401)
    expect((await missing.json()).error.code).toBe("authentication_failed")
    expect((await call(validBody, { cookie: "__session=abc" })).status).toBe(401)
    authFailure = new ApiError(401, "Authentication failed")
    const refusedBearer = await call()
    expect(refusedBearer.status).toBe(401)
    expect((await refusedBearer.json()).error.code).toBe("authentication_failed")
    expect(calls).toEqual([])
  })

  test("a suspended caller gets 403 account_suspended", async () => {
    authFailure = new ApiError(403, "Your account has been suspended by your organisation.", "account_suspended")
    const suspended = await call()
    expect(suspended.status).toBe(403)
    expect((await suspended.json()).error.code).toBe("account_suspended")
    authFailure = null
    provisioned = { id: USER, suspendedAt: new Date() }
    expect((await call()).status).toBe(403)
    expect(calls).toEqual([])
    expect(provisionCalls).toEqual([])
  })

  test("an unprovisioned caller is not written by the route; the registration provisions it after its checks", async () => {
    provisioned = undefined
    const response = await call()
    expect(response.status).toBe(200)
    expect(provisionCalls).toEqual([])
    expect(calls[0]?.caller).toMatchObject({
      subject: SUBJECT,
      user: { kind: "provision", subject: SUBJECT, email: "a@example.test" },
    })
  })

  test("an unprovisioned caller refused by the registration leaves no user behind", async () => {
    provisioned = undefined
    outcome = refused(401, "bad_proof")
    expect((await call()).status).toBe(401)
    expect(provisionCalls).toEqual([])
  })

  test("rate limits by address and globally up front; target limits come from the service after verification", async () => {
    await call({ ...validBody, makCosign: "A".repeat(86) })
    expect(consumed).toEqual([{ address: "203.0.113.4", global: true }])
    limits = { address: false }
    expect((await call()).status).toBe(429)
    limits = {}
    outcome = refused(429, "rate_limited")
    const limited = await call()
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBeTruthy()
    expect(failures).toEqual([])
  })

  test("a registration refused because the account was suspended mid-flight answers account_suspended", async () => {
    outcome = refused(403, "suspended")
    const response = await call()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("account_suspended")
  })

  test("every 401 refusal shares one body and the reason is audited server-side", async () => {
    const bodies = new Set<string>()
    for (const reason of [
      "foreign_tenant",
      "bad_proof",
      "bad_cosign",
      "mak_absent",
      "stale",
      "replayed_nonce",
      "console_mismatch",
      "key_reused",
    ] as const) {
      outcome = refused(401, reason)
      const response = await call()
      expect(response.status).toBe(401)
      bodies.add(await response.text())
    }
    expect(bodies.size).toBe(1)
    expect(JSON.parse([...bodies][0]!).error.code).toBe("user_key_failed")
    expect(failures).toHaveLength(8)
    expect(failures[0]).toMatchObject({ tenantId: TENANT, reason: "foreign_tenant", keyThumbprint: "K".repeat(43) })
    expect(JSON.stringify(failures)).not.toContain(BEARER)
  })

  test("blocked, cap and unavailable refusals have their own codes", async () => {
    const cases: ReadonlyArray<[RegisterOutcome, number, string]> = [
      [refused(403, "blocked"), 403, "user_key_blocked"],
      [refused(409, "cap_reached"), 409, "user_key_cap_reached"],
      [refused(503, "nonce_store_unavailable"), 503, "user_key_unavailable"],
    ]
    for (const [value, status, code] of cases) {
      outcome = value
      const response = await call()
      expect(response.status).toBe(status)
      expect((await response.json()).error.code).toBe(code)
    }
  })

  test("a revoked machine answers the signed notice with 403", async () => {
    outcome = {
      kind: "revoked",
      activationId: ENROLLMENT,
      keyThumbprint: "K".repeat(43),
      rawBody: '{"v":2}',
      signature: "notice.signature",
    }
    const response = await call()
    expect(response.status).toBe(403)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("enrollment_revoked")
    expect(await response.json()).toMatchObject({
      error: { code: "enrollment_revoked", status: 403, details: { notice: '{"v":2}' } },
    })
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("notice.signature")
  })

  test("never logs the bearer, proof, nonce or co-signature", async () => {
    outcome = refused(401, "bad_proof")
    await call({ ...validBody, makCosign: "C".repeat(86) })
    const serialised = JSON.stringify(logs)
    for (const secretish of [BEARER, validBody.proof, validBody.nonce, "C".repeat(86)]) {
      expect(serialised).not.toContain(secretish)
    }
  })
})
