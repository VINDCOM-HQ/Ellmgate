import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { randomUUID } from "node:crypto"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ACTIVATION = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

type AuditRow = { action: string; tenantId: string; details: Record<string, unknown> }

let mode: EnrollmentUserKeyAdmin.EnrolledDeviceMode = "off"
let binding: "asserted" | "machine_attested" = "asserted"
let presented: "user_key" | "user_activation" | "machine_activation" | "none" = "user_key"
const audits: AuditRow[] = []
const warnings: Array<Record<string, unknown>> = []

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: async (row: AuditRow) => {
        audits.push(row)
      },
    }),
  }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (_message: string, fields: Record<string, unknown>) => {
      warnings.push(fields)
    },
  },
}))
function presentedUserKey() {
  return {
    attested: false,
    key: {
      id: randomUUID(),
      activationId: ACTIVATION,
      userId: randomUUID(),
      binding,
      attestedAt: binding === "machine_attested" ? new Date() : null,
      keyPub: "pub",
      keyThumbprint: "thumbprint",
      activation: { makPub: { kty: "EC" }, deviceKeyThumbprint: null },
    },
  }
}

function presentedActivation(scope: "user" | "machine") {
  return {
    id: ACTIVATION,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub: "K".repeat(43),
    deviceKeyThumbprint: "D".repeat(43),
    revokedAt: null,
    makThumbprint: null,
    scope,
  }
}

mock.module("./enforcement", () => ({
  enforceDeviceEnrollment: async () => ({
    kind: "continue",
    activation:
      presented === "user_activation"
        ? presentedActivation("user")
        : presented === "machine_activation"
          ? presentedActivation("machine")
          : null,
    userKey: presented === "user_key" ? presentedUserKey() : null,
  }),
}))
mock.module("./user-key-policy", () => ({
  loadUserKeyPolicy: async () => ({
    requireEnrolledDeviceMode: mode,
    userKeyCapDefault: 25,
    userKeyDormantDays: 90,
    attestationMaxAgeHours: 24,
  }),
}))
mock.module("./activation-store", () => ({ deviceProofDeps: () => ({}) }))
mock.module("./user-key-store", () => ({ userKeyProofDeps: () => ({}) }))
mock.module("./bearer-hash", () => ({ bearerHashOf: async () => null }))
mock.module("./rate-limits", () => ({ trustedClientAddress: () => "198.51.100.7" }))
mock.module("./signing", () => ({ signRevocation: async () => "" }))
mock.module("./user-key-signing", () => ({
  loadUserKeySigner: async () => {
    throw new Error("no signer in this test")
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({ findAgentCallerUser: async () => null }))

const { enrollmentGate } = await import("./request-gate")

afterAll(() => mock.restore())

function caller() {
  return { tenantId: TENANT, userId: randomUUID() }
}

async function gate(who = caller()) {
  return enrollmentGate(new Request("https://console.example.com/api/v1/device/config"), "config", who)
}

beforeEach(() => {
  audits.length = 0
  warnings.length = 0
  binding = "asserted"
  presented = "user_key"
})

describe("enrollment gate: Require enrolled device off", () => {
  it("admits an asserted device and writes nothing", async () => {
    mode = "off"
    expect((await gate()).kind).toBe("continue")
    expect(audits).toEqual([])
    expect(warnings).toEqual([])
  })
})

describe("enrollment gate: Require enrolled device in report mode", () => {
  it("admits a device enforce mode would refuse and audits enrolled_device_would_refuse", async () => {
    mode = "report"
    const who = caller()
    const result = await gate(who)
    expect(result.kind).toBe("continue")
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      action: "enrolled_device_would_refuse",
      tenantId: TENANT,
      details: { reason: "asserted", purpose: "config", subject: who.userId },
    })
    expect(warnings).toEqual([{ purpose: "config", reason: "asserted", mode: "report" }])
  })

  it("samples the audit to one per user and reason in ten minutes", async () => {
    mode = "report"
    const who = caller()
    await gate(who)
    await gate(who)
    expect(audits).toHaveLength(1)
    await gate(caller())
    expect(audits).toHaveLength(2)
  })

  it("audits nothing for a device enforce mode would admit", async () => {
    mode = "report"
    binding = "machine_attested"
    expect((await gate()).kind).toBe("continue")
    expect(audits).toEqual([])
  })
})

describe("enrollment gate: Require enrolled device enforced", () => {
  it("refuses with 403 enrolled_device_required and audits the refusal", async () => {
    mode = "enforce"
    const result = await gate()
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(403)
    expect((await result.response.json()).error.code).toBe("enrolled_device_required")
    expect(audits.map((row) => row.action)).toEqual(["enrolled_device_required_refused"])
  })

  it("a report-mode sample does not suppress the enforce-mode refusal audit for the same user", async () => {
    const who = caller()
    mode = "report"
    await gate(who)
    mode = "enforce"
    await gate(who)
    expect(audits.map((row) => row.action)).toEqual([
      "enrolled_device_would_refuse",
      "enrolled_device_required_refused",
    ])
  })
})

describe("enrollment gate: an engine signing in while Require enrolled device is enforced", () => {
  async function bootstrap(who = caller()) {
    return enrollmentGate(new Request("https://console.example.com/api/v1/device/bootstrap"), "bootstrap", who)
  }

  it("admits the sign-in bootstrap of an engine that presents its user-scope enrolment's device proof", async () => {
    mode = "enforce"
    presented = "user_activation"
    const result = await bootstrap()
    expect(result.kind).toBe("continue")
    expect(audits).toEqual([])
    expect(warnings).toEqual([])
  })

  it("refuses the sign-in bootstrap that carries no device proof with enrolled_device_required (no_proof)", async () => {
    mode = "enforce"
    presented = "none"
    const who = caller()
    const result = await bootstrap(who)
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(403)
    expect((await result.response.json()).error.code).toBe("enrolled_device_required")
    expect(audits[0]).toMatchObject({
      action: "enrolled_device_required_refused",
      details: { reason: "no_proof", purpose: "bootstrap", subject: who.userId },
    })
  })

  it("refuses the sign-in bootstrap of a machine-scope device proof without a user key", async () => {
    mode = "enforce"
    presented = "machine_activation"
    const result = await bootstrap()
    expect(result.kind).toBe("respond")
    expect(warnings).toEqual([{ purpose: "bootstrap", reason: "machine_proof", mode: "enforce" }])
  })
})
