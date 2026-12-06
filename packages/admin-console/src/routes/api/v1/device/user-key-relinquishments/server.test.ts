import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { RelinquishOutcome } from "#lib/server/enrollment/user-key-relinquish.ts"

const TENANT = "11111111-1111-4111-8111-111111111111"
const KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

let outcome: RelinquishOutcome
let allowed: boolean
const consumed: Array<Record<string, unknown>> = []
const bodies: unknown[] = []

mock.module("#lib/server/enrollment/user-key-relinquish.ts", () => ({
  relinquishUserKey: async (_deps: unknown, _headers: Headers, body: unknown) => {
    bodies.push(body)
    return outcome
  },
}))
mock.module("#lib/server/enrollment/user-key-store.ts", () => ({
  findUserKeyRecord: async () => null,
  userKeyProofDeps: () => ({}),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "203.0.113.8",
  allowEnrollmentRequest: async (_action: string, keys: Record<string, unknown>) => {
    consumed.push(keys)
    return allowed
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const { POST } = await import("./+server")

function call(body: string | null, headers: Record<string, string> = {}) {
  return POST({
    request: new Request("https://console.example.com/api/v1/device/user-key-relinquishments", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ellmgate-user-key-id": KEY_ID, ...headers },
      ...(body === null ? {} : { body }),
    }),
  } as never)
}

beforeEach(() => {
  outcome = {
    kind: "relinquished",
    tenantId: TENANT,
    response: { state: "revoked", userKeyId: KEY_ID },
    changed: true,
  }
  allowed = true
  consumed.length = 0
  bodies.length = 0
})

afterAll(() => mock.restore())

describe("POST /api/v1/device/user-key-relinquishments", () => {
  test("accepts an empty body, {} and the allowlisted idp_refused reason", async () => {
    for (const body of [null, "", "{}", '{"reason":"idp_refused"}']) {
      const response = await call(body)
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(await response.json()).toEqual({ data: { state: "revoked", userKeyId: KEY_ID } })
    }
    expect(bodies).toEqual([{}, {}, {}, { reason: "idp_refused" }])
  })

  test("refuses other reasons, unknown fields, duplicate keys, arrays and oversized bodies", async () => {
    for (const body of [
      '{"reason":"admin"}',
      '{"reason":"idp_refused","block":true}',
      '{"reason":"idp_refused","reason":"idp_refused"}',
      "[]",
      `{"reason":"${"x".repeat(300)}"}`,
      "not json",
    ]) {
      expect((await call(body)).status).toBe(400)
    }
    expect(bodies).toEqual([])
  })

  test("needs no bearer and rate limits by address and globally up front", async () => {
    await call("{}")
    expect(consumed).toEqual([{ address: "203.0.113.8", global: true }])
    allowed = false
    expect((await call("{}")).status).toBe(429)
    allowed = true
    outcome = { kind: "refused", status: 429, code: "rate_limited", reason: "rate_limited" }
    expect((await call("{}")).status).toBe(429)
  })

  test("a refused proof answers device_proof_failed", async () => {
    outcome = { kind: "refused", status: 401, code: "device_proof_failed", reason: "bad_signature" }
    const response = await call("{}")
    expect(response.status).toBe(401)
    expect((await response.json()).error.code).toBe("device_proof_failed")
  })
})
