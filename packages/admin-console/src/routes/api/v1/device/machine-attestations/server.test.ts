import { bindRequestClientAddress, requestClientAddress } from "#lib/server/client-address.ts"
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { AttestOutcome } from "#lib/server/enrollment/machine-attestation-service.ts"

const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const TENANT = "11111111-1111-4111-8111-111111111111"

let outcome: AttestOutcome
let allowed: boolean
const consumed: Array<Record<string, unknown>> = []
const calls: Array<{ body: unknown; clientAddress: string }> = []
const logs: Array<Record<string, unknown>> = []

mock.module("#lib/server/enrollment/machine-attestation-service.ts", () => ({
  attestMachine: async (_deps: unknown, _headers: Headers, body: unknown, clientAddress: string) => {
    calls.push({ body, clientAddress })
    return outcome
  },
}))
mock.module("#lib/server/enrollment/attestation-deps.ts", () => ({ attestDeps: () => ({}) }))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: requestClientAddress,
  allowEnrollmentRequest: async (_action: string, keys: Record<string, unknown>) => {
    consumed.push(keys)
    return allowed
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

const mak = {
  pub: {
    kty: "EC",
    crv: "P-256",
    x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
    y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
  },
  protection: "tpm",
}
const validBody = { v: 1, mak, possession: "A".repeat(86), authorisation: "A".repeat(86) }
const duplicateKeys = `{"v":1,"v":1,"mak":${JSON.stringify(mak)},"possession":"${"A".repeat(86)}","authorisation":"${"A".repeat(86)}"}`

function call(body: unknown = validBody, headers: Record<string, string> = {}) {
  const request = new Request("https://console.example.com/api/v1/device/machine-attestations", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-ellmgate-enrollment-id": ENROLLMENT,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  bindRequestClientAddress(request, "203.0.113.9")
  return POST({
    request,
  } as never)
}

beforeEach(() => {
  outcome = {
    kind: "attested",
    activationId: ENROLLMENT,
    tenantId: TENANT,
    makThumbprint: "T".repeat(43),
    replaced: false,
    rawBody: '{"v":1}',
    signature: "envelope.signature",
  }
  allowed = true
  consumed.length = 0
  calls.length = 0
  logs.length = 0
})

afterAll(() => mock.restore())

describe("POST /api/v1/device/machine-attestations", () => {
  test("returns the signed body with no-store", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('{"v":1}')
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("envelope.signature")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(calls[0]?.clientAddress).toBe("203.0.113.9")
  })

  test("rate limits by address and globally up front; a per-enrolment refusal from the service is 429", async () => {
    await call()
    expect(consumed).toEqual([{ address: "203.0.113.9", global: true }])
    allowed = false
    expect((await call()).status).toBe(429)
    allowed = true
    outcome = { kind: "refused", status: 429, code: "rate_limited", reason: "rate_limited" }
    const limited = await call()
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBeTruthy()
  })

  test("refuses malformed bodies, duplicate keys, oversized bodies and private key material with 400", async () => {
    for (const body of [
      "not json",
      {},
      { ...validBody, v: 2 },
      { ...validBody, extra: true },
      { ...validBody, mak: { ...mak, pub: { ...mak.pub, d: "secret" } } },
      { ...validBody, possession: "MEUCIQ" },
      { ...validBody, replace: "yes" },
      duplicateKeys,
      { ...validBody, padding: "x".repeat(3000) },
    ]) {
      expect((await call(body)).status).toBe(400)
    }
    expect(calls).toEqual([])
  })

  test("maps refusals to fixed bodies and logs the reason server-side only", async () => {
    outcome = { kind: "refused", status: 401, code: "machine_attestation_failed", reason: "authorisation_failed" }
    const response = await call()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const text = await response.text()
    expect(JSON.parse(text).error.code).toBe("machine_attestation_failed")
    expect(text).not.toContain("authorisation_failed")
    expect(logs).toContainEqual(expect.objectContaining({ reason: "authorisation_failed" }))
    outcome = { kind: "refused", status: 503, code: "device_proof_unavailable", reason: "proof_store_unavailable" }
    const unavailable = await call()
    expect(unavailable.status).toBe(503)
    expect(unavailable.headers.get("retry-after")).toBe("30")
  })

  test("passes a signed revocation notice through unchanged", async () => {
    outcome = { kind: "respond", response: new Response("notice", { status: 403 }) }
    const response = await call()
    expect(response.status).toBe(403)
    expect(await response.text()).toBe("notice")
  })

  test("never logs signatures or key material", async () => {
    outcome = { kind: "refused", status: 401, code: "machine_attestation_failed", reason: "mak_possession_failed" }
    await call()
    const serialised = JSON.stringify(logs)
    for (const secretish of [validBody.possession, mak.pub.x]) {
      expect(serialised).not.toContain(secretish)
    }
  })
})
