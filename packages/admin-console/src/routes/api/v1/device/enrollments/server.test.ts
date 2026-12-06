import { bindRequestClientAddress, requestClientAddress } from "#lib/server/client-address.ts"
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { EnrollOutcome } from "#lib/server/enrollment/enroll-service.ts"
import * as actualService from "#lib/server/enrollment/enroll-service.ts"

const TOKEN_ID = "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"
const TENANT = "11111111-1111-4111-8111-111111111111"

let outcome: EnrollOutcome
let allowed: Record<string, boolean>
const consumed: Array<{ action: string; keys: Record<string, unknown> }> = []
const enrollCalls: Array<{ clientAddress: string }> = []
const failures: Array<Record<string, unknown>> = []
const logs: Array<{ level: string; context: Record<string, unknown> }> = []

mock.module("#lib/server/enrollment/enroll-service.ts", () => ({
  ...actualService,
  enroll: async (_deps: unknown, _body: unknown, context: { clientAddress: string }) => {
    enrollCalls.push(context)
    return outcome
  },
}))
mock.module("#lib/server/enrollment/enroll-deps.ts", () => ({ enrollDeps: () => ({}) }))
mock.module("#lib/server/enrollment/enrollment-repository.ts", () => ({
  recordEnrollmentFailure: async (input: Record<string, unknown>) => void failures.push(input),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: requestClientAddress,
  allowEnrollmentRequest: async (action: string, keys: Record<string, unknown>) => {
    consumed.push({ action, keys })
    const bucket = keys.subject !== undefined ? "subject" : "address"
    return allowed[bucket] ?? true
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: (_m: string, context: Record<string, unknown>) => logs.push({ level: "info", context }),
    warn: (_m: string, context: Record<string, unknown>) => logs.push({ level: "warn", context }),
    error: (_m: string, context: Record<string, unknown>) => logs.push({ level: "error", context }),
    debug: () => {},
  },
}))

const { POST } = await import("./+server")

const validBody = {
  v: 1,
  tokenId: TOKEN_ID,
  consoleUrl: "https://console.example.com",
  nonce: "YGFiY2RlZmdoaWprbG1ubw",
  deviceKeyPub: "Kay64UG8yvCyLhqU000LxzYeUm0L_hLIl5S8kyKWbdc",
  clientProof: "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
}

function call(body: unknown = validBody, headers: Record<string, string> = {}) {
  const request = new Request("https://console.example.com/api/v1/device/enrollments", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  bindRequestClientAddress(request, "203.0.113.7")
  return POST({ request } as never)
}

beforeEach(() => {
  outcome = {
    ok: true,
    tenantId: TENANT,
    tokenId: TOKEN_ID,
    activationId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    usageAlert: false,
    rawBody: '{"v":1}',
    signature: "envelope.signature",
  }
  allowed = {}
  consumed.length = 0
  enrollCalls.length = 0
  failures.length = 0
  logs.length = 0
})

afterAll(() => mock.restore())

describe("POST /api/v1/device/enrollments", () => {
  test("returns the signed body unchanged with no-store", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('{"v":1}')
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("envelope.signature")
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("every refusal is the same 401 enrollment_failed body", async () => {
    const bodies = new Set<string>()
    for (const reason of [
      "unknown_token",
      "revoked",
      "expired",
      "exhausted",
      "hourly_cap",
      "bad_proof",
      "replayed_nonce",
      "origin_mismatch",
      "duplicate_device_key",
      "key_unreadable",
    ] as const) {
      outcome = { ok: false, reason, tenantId: TENANT, tokenId: TOKEN_ID }
      const response = await call()
      expect(response.status).toBe(401)
      expect(response.headers.get("cache-control")).toBe("no-store")
      bodies.add(await response.text())
    }
    expect(bodies.size).toBe(1)
    expect(JSON.parse([...bodies][0]!).error.code).toBe("enrollment_failed")
  })

  test("logs and audits the detailed reason server-side only", async () => {
    outcome = { ok: false, reason: "bad_proof", tenantId: TENANT, tokenId: TOKEN_ID }
    const response = await call()
    expect(await response.text()).not.toContain("bad_proof")
    expect(failures).toEqual([
      { tenantId: TENANT, tokenId: TOKEN_ID, reason: "bad_proof", clientAddress: "203.0.113.7" },
    ])
    expect(logs).toContainEqual({
      level: "warn",
      context: { reason: "bad_proof", tokenId: TOKEN_ID, clientAddress: "203.0.113.7" },
    })
  })

  test("never logs the client proof, nonce or device key", async () => {
    outcome = { ok: false, reason: "bad_proof", tenantId: TENANT, tokenId: TOKEN_ID }
    await call()
    const serialised = JSON.stringify(logs)
    for (const secretish of [validBody.clientProof, validBody.nonce, validBody.deviceKeyPub]) {
      expect(serialised).not.toContain(secretish)
    }
  })

  test("answers 503 when the console cannot complete enrolment", async () => {
    for (const reason of ["nonce_store_unavailable", "console_misconfigured", "signing_unavailable"] as const) {
      outcome = { ok: false, reason }
      const response = await call()
      expect(response.status).toBe(503)
      expect((await response.json()).error.code).toBe("enrollment_unavailable")
    }
  })

  test("rejects malformed input with 400 before consulting any token", async () => {
    for (const body of [
      "not json",
      {},
      { ...validBody, token: "egt_x" },
      { ...validBody, tokenId: "../../etc" },
      { ...validBody, reported: { hostname: "a\r\nb", platform: "linux" } },
      { ...validBody, nonce: "short" },
    ]) {
      const response = await call(body)
      expect(response.status).toBe(400)
      const issues = ((await response.json()) as { error: { details: { issues: unknown[] } } }).error.details.issues
      expect(issues.length).toBeGreaterThan(0)
    }
    expect(enrollCalls).toEqual([])
  })

  test("names the refused field in details.issues", async () => {
    const response = await call({ ...validBody, nonce: "short" })
    expect(
      ((await response.json()) as { error: { details: { issues: { path: string }[] } } }).error.details.issues,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining("nonce") })]))
  })

  test("accepts a v2 body carrying a MAK and refuses malformed MAK material with 400", async () => {
    const mak = {
      pub: {
        kty: "EC",
        crv: "P-256",
        x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
        y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
      },
      protection: "tpm",
      possession: "A".repeat(86),
    }
    const v2 = { ...validBody, v: 2, mak }
    expect((await call(v2)).status).toBe(200)
    expect(enrollCalls).toHaveLength(1)
    for (const body of [
      { ...v2, mak: { ...mak, possession: "MEUCIQ" } },
      { ...v2, mak: { ...mak, protection: "hsm" } },
      { ...v2, mak: { ...mak, pub: { ...mak.pub, d: "secret" } } },
      { ...v2, mak: { ...mak, pub: { ...mak.pub, y: mak.pub.x } } },
      { ...v2, mak: { pub: mak.pub, protection: "tpm" } },
      { ...validBody, mak },
      { ...v2, v: 3 },
    ]) {
      expect((await call(body)).status).toBe(400)
    }
    expect(enrollCalls).toHaveLength(1)
  })

  test("the MAK refusals share the same 401 enrollment_failed body", async () => {
    for (const reason of ["mak_invalid", "mak_possession_failed", "mak_reused", "mak_required"] as const) {
      outcome = { ok: false, reason, tenantId: TENANT, tokenId: TOKEN_ID }
      const response = await call()
      expect(response.status).toBe(401)
      expect((await response.json()).error.code).toBe("enrollment_failed")
    }
  })

  test("rejects an oversized body", async () => {
    const response = await call({ ...validBody, padding: "x".repeat(20_000) })
    expect(response.status).toBe(400)
    expect(enrollCalls).toEqual([])
  })

  test("rate limits by trusted client address and globally, then by token id", async () => {
    await call()
    expect(consumed).toEqual([
      { action: "enroll", keys: { address: "203.0.113.7", global: true } },
      { action: "enroll", keys: { subject: TOKEN_ID } },
    ])
    allowed = { address: false }
    expect((await call()).status).toBe(429)
    allowed = { subject: false }
    expect((await call()).status).toBe(429)
  })

  test("uses only the address stamped by the hooks, never X-Forwarded-For", async () => {
    await call(validBody, { "x-forwarded-for": "198.51.100.99" })
    expect(enrollCalls[0]?.clientAddress).toBe("203.0.113.7")
  })

  test("does not depend on the Enterprise OIDC loader or SSO configuration", () => {
    const source = readFileSync(join(import.meta.dir, "+server.ts"), "utf8")
    expect(source).not.toContain("enterprise-loader")
    expect(source).not.toContain("IdentityProviderStore")
  })
})
