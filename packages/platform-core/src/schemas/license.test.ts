import { describe, expect, it } from "bun:test"
import { License } from "./license"

const TENANT = "11111111-2222-4333-8444-555555555555"
const SENT_AT = "2026-06-01T00:00:00.000Z"

function heartbeat(overrides: Record<string, unknown> = {}) {
  return { tenantId: TENANT, licenseKey: "IRB-ENTERPRISE-KEY", currentSeatCount: 3, ...overrides }
}

function registration(index: number) {
  return { userId: `user-${index}`, hostname: `host-${index}`, lastSeen: SENT_AT }
}

describe("License.HeartbeatRequestSchema", () => {
  it("requires the licence key and trims it", () => {
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ licenseKey: undefined })).success).toBe(false)
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ licenseKey: "   " })).success).toBe(false)
    const parsed = License.HeartbeatRequestSchema.parse(heartbeat({ licenseKey: "IRB-KEY\n" }))
    expect(parsed.licenseKey).toBe("IRB-KEY")
  })

  it("rejects an oversized licence key", () => {
    const licenseKey = "k".repeat(License.MAX_LICENSE_KEY_LENGTH + 1)
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ licenseKey })).success).toBe(false)
  })

  it("accepts sentAt only as an ISO datetime", () => {
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ sentAt: SENT_AT })).success).toBe(true)
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ sentAt: "yesterday" })).success).toBe(false)
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ sentAt: 1717200000000 })).success).toBe(false)
  })

  it("bounds the agent registrations array and its strings", () => {
    const atLimit = Array.from({ length: License.MAX_AGENT_REGISTRATIONS }, (_, index) => registration(index))
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ agentRegistrations: atLimit })).success).toBe(true)
    const overLimit = [...atLimit, registration(License.MAX_AGENT_REGISTRATIONS)]
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ agentRegistrations: overLimit })).success).toBe(false)
    const longUser = [{ ...registration(0), userId: "u".repeat(257) }]
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ agentRegistrations: longUser })).success).toBe(false)
    const longHost = [{ ...registration(0), hostname: "h".repeat(257) }]
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ agentRegistrations: longHost })).success).toBe(false)
  })

  it("bounds the console version and seat count", () => {
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ adminConsoleVersion: "v".repeat(65) })).success).toBe(
      false,
    )
    expect(License.HeartbeatRequestSchema.safeParse(heartbeat({ adminConsoleVersion: "2.4.0" })).success).toBe(true)
    expect(
      License.HeartbeatRequestSchema.safeParse(heartbeat({ currentSeatCount: License.MAX_SEAT_COUNT + 1 })).success,
    ).toBe(false)
  })
})

describe("License.DeactivationRequestSchema", () => {
  it("accept an optional licence key", () => {
    expect(License.DeactivationRequestSchema.safeParse({ reason: "moving" }).success).toBe(true)
    expect(License.DeactivationRequestSchema.safeParse({ licenseKey: "IRB-KEY", reason: "moving" }).success).toBe(true)
    expect(License.DeactivationRequestSchema.safeParse({ licenseKey: "" }).success).toBe(false)
    expect(
      License.DeactivationRequestSchema.safeParse({ licenseKey: "k".repeat(License.MAX_LICENSE_KEY_LENGTH + 1) })
        .success,
    ).toBe(false)
  })
})

describe("adminConsoleUrl is restricted to http(s)", () => {
  const attributionRequests = [
    {
      name: "activation",
      schema: License.ActivationRequestSchema,
      base: { licenseKey: "IRB-KEY", registrantEmail: "admin@acme.example", companyName: "Acme" },
    },
    {
      name: "community activation",
      schema: License.CommunitySelfRegisterRequestSchema,
      base: {
        tenantId: TENANT,
        tenantName: "Acme",
        registrationToken: "a".repeat(64),
        registrantEmail: "admin@acme.example",
      },
    },
    {
      name: "enterprise request",
      schema: License.EnterpriseLicenseRequestPayloadSchema,
      base: {
        tenantId: TENANT,
        tenantName: "Acme",
        registrationToken: "a".repeat(64),
        registrantEmail: "admin@acme.example",
      },
    },
    {
      name: "attribution record",
      schema: License.ActivationAttributionRecordSchema,
      base: {
        ipAddress: "203.0.113.10",
        geoRegion: "203.0.x.x",
        geoLocationLabel: "Approx. region",
        companyName: "Acme",
        registrantEmail: "admin@acme.example",
        capturedAt: SENT_AT,
      },
    },
  ] as const

  for (const entry of attributionRequests) {
    it(`${entry.name}: accepts https and http, rejects ftp and javascript`, () => {
      expect(entry.schema.safeParse({ ...entry.base, adminConsoleUrl: "https://console.acme.example" }).success).toBe(
        true,
      )
      expect(entry.schema.safeParse({ ...entry.base, adminConsoleUrl: "http://10.0.0.5:3000" }).success).toBe(true)
      expect(entry.schema.safeParse({ ...entry.base, adminConsoleUrl: "ftp://console.acme.example" }).success).toBe(
        false,
      )
      expect(entry.schema.safeParse({ ...entry.base, adminConsoleUrl: "javascript:alert(1)" }).success).toBe(false)
    })
  }

  it("isHttpUrl rejects the opaque null origin", () => {
    expect(License.isHttpUrl("null")).toBe(false)
    expect(License.isHttpUrl("https://console.acme.example")).toBe(true)
  })
})

describe("License.ActivationRequestSchema licence key", () => {
  it("trims the key and rejects whitespace-only input", () => {
    const base = { registrantEmail: "admin@acme.example", companyName: "Acme" }
    expect(License.ActivationRequestSchema.parse({ ...base, licenseKey: "IRB-KEY\r\n" }).licenseKey).toBe("IRB-KEY")
    expect(License.ActivationRequestSchema.safeParse({ ...base, licenseKey: " \n" }).success).toBe(false)
    expect(License.VerifyRequestSchema.parse({ licenseKey: "\tIRB-KEY" }).licenseKey).toBe("IRB-KEY")
  })
})

describe("auditTrail licence feature", () => {
  it("covers verification and gap reports, not the audit list every edition can read", () => {
    const feature = License.FEATURE_CATALOG.find((definition) => definition.key === "auditTrail")
    expect(feature?.description).toBe(
      "Audit trail hash-chain verification and agent gap reports (every edition records audit events and lists them on the Audit Log page)",
    )
    expect(License.ENTERPRISE_NAV_ROUTES.some((route) => route.href === "/audit-log")).toBe(false)
  })
})
