import { describe, expect, it } from "bun:test"
import { License } from "./license"

const TENANT = "11111111-2222-4333-8444-555555555555"
const TOKEN = "a".repeat(64)
const CONTROL_CHARACTERS = ["\u0000", "\u0007", "\u001b", "\u007f", "\n", "\r", "\t"]

function activation(overrides: Record<string, unknown> = {}) {
  return { licenseKey: "IRB-KEY", registrantEmail: "admin@acme.example", companyName: "Acme Corp", ...overrides }
}

function selfRegister(overrides: Record<string, unknown> = {}) {
  return { tenantId: TENANT, tenantName: "Acme Corp", registrationToken: TOKEN, ...overrides }
}

function communitySelfRegister(overrides: Record<string, unknown> = {}) {
  return selfRegister({ registrantEmail: "admin@acme.example", ...overrides })
}

function heartbeat(overrides: Record<string, unknown> = {}) {
  return { tenantId: TENANT, licenseKey: "IRB-KEY", ...overrides }
}

function heartbeatResponse(warnings: readonly string[]) {
  return { status: "active", expiresAt: null, warnings, gracePeriodUntil: null }
}

describe("License console-facing request schemas reject control characters", () => {
  const singleLineCases: Array<
    [string, (value: string) => unknown, { safeParse(input: unknown): { success: boolean } }]
  > = [
    ["activation companyName", (value) => activation({ companyName: `Acme${value}` }), License.ActivationRequestSchema],
    [
      "activation adminConsoleIp",
      (value) => activation({ adminConsoleIp: `10.0.0.1${value}` }),
      License.ActivationRequestSchema,
    ],
    [
      "activation adminConsoleVersion",
      (value) => activation({ adminConsoleVersion: `2.4.0${value}` }),
      License.ActivationRequestSchema,
    ],
    [
      "self-register tenantName",
      (value) => selfRegister({ tenantName: `Acme${value}` }),
      License.SelfRegisterRequestSchema,
    ],
    [
      "community self-register adminConsoleVersion",
      (value) => communitySelfRegister({ adminConsoleVersion: `2.4.0${value}` }),
      License.CommunitySelfRegisterRequestSchema,
    ],
    [
      "community activation companyName",
      (value) => ({ registrantEmail: "admin@acme.example", companyName: `Acme${value}` }),
      License.CommunityActivateRequestSchema,
    ],
    [
      "heartbeat agent hostname",
      (value) =>
        heartbeat({
          agentRegistrations: [{ userId: "u", hostname: `h${value}`, lastSeen: "2026-06-01T00:00:00.000Z" }],
        }),
      License.HeartbeatRequestSchema,
    ],
    [
      "heartbeat adminConsoleVersion",
      (value) => heartbeat({ adminConsoleVersion: `2.4.0${value}` }),
      License.HeartbeatRequestSchema,
    ],
  ]

  it.each(singleLineCases)("rejects NUL and control characters in the %s", (_name, build, schema) => {
    for (const character of CONTROL_CHARACTERS) {
      expect(schema.safeParse(build(character)).success).toBe(false)
    }
    expect(schema.safeParse(build("")).success).toBe(true)
  })

  it("allows line breaks and tabs in a deactivation reason but no other control character", () => {
    expect(License.DeactivationRequestSchema.safeParse({ reason: "moved\nto a new host\twith care" }).success).toBe(
      true,
    )
    for (const character of ["\u0000", "\u0007", "\u001b", "\u007f"]) {
      expect(License.DeactivationRequestSchema.safeParse({ reason: `moved${character}` }).success).toBe(false)
    }
  })

  it("bounds the text fields at the same lengths as the activation server", () => {
    expect(License.ActivationRequestSchema.safeParse(activation({ companyName: "a".repeat(257) })).success).toBe(false)
    expect(License.ActivationRequestSchema.safeParse(activation({ adminConsoleIp: "1".repeat(46) })).success).toBe(
      false,
    )
    expect(License.ActivationRequestSchema.safeParse(activation({ companyName: "" })).success).toBe(false)
    expect(License.DeactivationRequestSchema.safeParse({ reason: "r".repeat(501) }).success).toBe(false)
    expect(License.DeactivationRequestSchema.safeParse({ reason: "" }).success).toBe(false)
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ adminConsoleVersion: "" })).success).toBe(true)
  })

  it("rejects control characters in the Enterprise licence request payload", () => {
    const payload = {
      tenantId: TENANT,
      tenantName: "Acme Corp",
      registrationToken: TOKEN,
      registrantEmail: "admin@acme.example",
      notes: "Trial for 50 seats\nStarting in June",
    }
    const schema = License.EnterpriseLicenseRequestPayloadSchema
    expect(schema.safeParse(payload).success).toBe(true)
    expect(schema.safeParse({ ...payload, notes: "a\u0000b" }).success).toBe(false)
    expect(schema.safeParse({ ...payload, tenantName: "Acme\nCorp" }).success).toBe(false)
  })

  it("bounds the encrypted request envelope like the activation server", () => {
    const envelope = { keyId: "k1", encryptedKey: "a".repeat(512), iv: "A".repeat(16), ciphertext: "c".repeat(64) }
    const schema = License.EncryptedRequestEnvelopeSchema
    expect(schema.safeParse(envelope).success).toBe(true)
    expect(schema.safeParse({ ...envelope, encryptedKey: "a".repeat(1025) }).success).toBe(false)
    expect(schema.safeParse({ ...envelope, ciphertext: "c".repeat(16385) }).success).toBe(false)
    expect(schema.safeParse({ ...envelope, iv: "A".repeat(15) }).success).toBe(false)
    expect(schema.safeParse({ ...envelope, iv: "A".repeat(15).concat("=") }).success).toBe(false)
  })

  it("keeps stripping unknown keys from the request schemas", () => {
    expect(License.ActivationRequestSchema.parse(activation({ extra: "x" }))).not.toHaveProperty("extra")
    expect(License.HeartbeatRequestSchema.parse(heartbeat({ extra: "x" }))).not.toHaveProperty("extra")
    expect(License.VerifyRequestSchema.parse({ licenseKey: "IRB-KEY", extra: "x" })).toEqual({ licenseKey: "IRB-KEY" })
  })
})

describe("License closed response values", () => {
  it("accepts only the known heartbeat warnings", () => {
    expect(
      License.HeartbeatResponseSchema.safeParse(heartbeatResponse([...License.HeartbeatWarningValues])).success,
    ).toBe(true)
    expect(License.HeartbeatResponseSchema.safeParse(heartbeatResponse(["license_exploded"])).success).toBe(false)
    expect(License.HeartbeatWarningSchema.options).toEqual([...License.HeartbeatWarningValues])
  })

  it("accepts only the known warnings on the agent licence info", () => {
    const info = { tier: "community", expiresAt: null, status: "active", gracePeriodUntil: null }
    expect(License.AgentLicenseInfoSchema.safeParse({ ...info, warnings: ["grace_period_active"] }).success).toBe(true)
    expect(License.AgentLicenseInfoSchema.safeParse({ ...info, warnings: ["unknown"] }).success).toBe(false)
  })

  it("accepts exactly the ten verify reasons", () => {
    expect(License.VerifyReasonValues).toHaveLength(10)
    for (const reason of License.VerifyReasonValues) {
      expect(License.VerifyResponseSchema.safeParse({ valid: false, reason }).success).toBe(true)
    }
    expect(License.VerifyResponseSchema.safeParse({ valid: false, reason: "because" }).success).toBe(false)
    expect(License.VerifyResponseSchema.safeParse({ valid: true }).success).toBe(true)
  })
})

describe("License tier-locked features", () => {
  const enterpriseCatalogKeys = License.FEATURE_CATALOG.filter((entry) => entry.minTier === "enterprise").map(
    (entry) => entry.key,
  )

  it("locks every Enterprise catalogue feature and its legacy aliases", () => {
    expect(License.ENTERPRISE_TIER_LOCKED_FEATURES.map((key): string => key).sort()).toEqual(
      [...new Set<string>([...enterpriseCatalogKeys, "ssoEntra", "auditExport"])].sort(),
    )
  })

  it("never lets a Community licence carry an Enterprise flag", () => {
    const everything = Object.fromEntries(Object.keys(License.UNLICENSED_FEATURES).map((key) => [key, true]))
    const community = License.featuresForTier("community", everything)
    for (const key of License.ENTERPRISE_TIER_LOCKED_FEATURES) {
      expect(community[key]).toBe(false)
    }
    expect(community.consoleAssistant).toBe(true)
    expect(License.hasFeature(License.featuresForTier("community", { ssoEntra: true }), "oidcSso")).toBe(false)
    expect(License.hasFeature(License.featuresForTier("community", { auditExport: true }), "siemExport")).toBe(false)
  })

  it("keeps Enterprise overrides and legacy aliases on an Enterprise licence", () => {
    const enterprise = License.featuresForTier("enterprise", { oidcSso: false, ssoEntra: true, hiveMind: false })
    expect(enterprise.oidcSso).toBe(true)
    expect(enterprise.hiveMind).toBe(false)
  })
})
