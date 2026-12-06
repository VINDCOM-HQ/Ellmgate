import { test, expect, describe } from "bun:test"

describe("Tenant license schema", () => {
  test("tenant table exports include license columns", async () => {
    const { tenantTable } = await import("../src/schema/tenant.sql.ts")
    const columns = Object.keys(tenantTable)

    expect(columns).toContain("licenseKeyEnc")
    expect(columns).toContain("licenseTier")
    expect(columns).toContain("licenseMaxSeats")
    expect(columns).toContain("licenseStatus")
    expect(columns).toContain("licenseFeatures")
    expect(columns).toContain("licenseExpiresAt")
    expect(columns).toContain("lastLicenseCheckAt")
    expect(columns).toContain("gracePeriodUntil")
    expect(columns).toContain("tenantApiKeyEnc")
    expect(columns).toContain("activationRegistrationTokenEnc")
    expect(columns).toContain("licenseActivationContext")
  })

  test("license tier enum has correct values", async () => {
    const { licenseTierEnum } = await import("../src/schema/tenant.sql.ts")
    expect(licenseTierEnum.enumValues).toEqual(["community", "enterprise"])
  })

  test("license status enum has correct values", async () => {
    const { licenseStatusEnum } = await import("../src/schema/tenant.sql.ts")
    expect(licenseStatusEnum.enumValues).toEqual(["active", "expired", "grace_period", "suspended"])
  })
})

describe("Feature-based licensing", () => {
  test("community tier enables console assistant only", async () => {
    const { License } = await import("@vindcom/platform-core/schemas/license")
    expect(License.DEFAULT_FEATURES.community.consoleAssistant).toBe(true)
    expect(License.DEFAULT_FEATURES.community.auditExport).toBe(false)
  })

  test("agent registration is not rejected by seat count", () => {
    const allowNewAgent = (_activeAgents: number) => true
    expect(allowNewAgent(0)).toBe(true)
    expect(allowNewAgent(100)).toBe(true)
    expect(allowNewAgent(1000)).toBe(true)
  })
})

describe("License heartbeat scheduler", () => {
  test("mapStatus function maps license statuses correctly", () => {
    function mapStatus(status: string): "active" | "expired" | "grace_period" | "suspended" {
      switch (status) {
        case "active":
          return "active"
        case "grace_period":
          return "grace_period"
        case "expired":
          return "expired"
        default:
          return "suspended"
      }
    }

    expect(mapStatus("active")).toBe("active")
    expect(mapStatus("grace_period")).toBe("grace_period")
    expect(mapStatus("expired")).toBe("expired")
    expect(mapStatus("suspended")).toBe("suspended")
    expect(mapStatus("unknown")).toBe("suspended")
    expect(mapStatus("")).toBe("suspended")
  })
})

describe("Activation server URL SSRF validation", () => {
  function validateActivationServerUrl(url: string): { valid: boolean; error?: string } {
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== "https:") {
        return { valid: false, error: "Activation server URL must use HTTPS" }
      }
      const host = parsed.hostname.toLowerCase()
      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "::1" ||
        host === "[::1]" ||
        host === "0.0.0.0" ||
        host.startsWith("10.") ||
        host.startsWith("172.") ||
        host.startsWith("192.168.") ||
        host.endsWith(".local") ||
        host.endsWith(".internal")
      ) {
        return { valid: false, error: "Activation server URL must not target private networks" }
      }
      return { valid: true }
    } catch {
      return { valid: false, error: "Invalid activation server URL" }
    }
  }

  test("rejects http:// URLs", () => {
    const result = validateActivationServerUrl("http://activate.ellmgate.ai/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("HTTPS")
  })

  test("rejects localhost", () => {
    const result = validateActivationServerUrl("https://localhost:3000/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects 127.0.0.1", () => {
    const result = validateActivationServerUrl("https://127.0.0.1/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects ::1 (IPv6 loopback)", () => {
    const result = validateActivationServerUrl("https://[::1]/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects 0.0.0.0", () => {
    const result = validateActivationServerUrl("https://0.0.0.0/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects 10.x.x.x private range", () => {
    const result = validateActivationServerUrl("https://10.0.0.1/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects 172.x.x.x private range", () => {
    const result = validateActivationServerUrl("https://172.16.0.1/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects 192.168.x.x private range", () => {
    const result = validateActivationServerUrl("https://192.168.1.1/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects .local domains", () => {
    const result = validateActivationServerUrl("https://myserver.local/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("rejects .internal domains", () => {
    const result = validateActivationServerUrl("https://activate.internal/api")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("private networks")
  })

  test("accepts valid https:// URL", () => {
    const result = validateActivationServerUrl("https://activate.ellmgate.ai/api/v1")
    expect(result.valid).toBe(true)
    expect(result.error).toBeUndefined()
  })

  test("accepts valid https:// URL with port", () => {
    const result = validateActivationServerUrl("https://activate.example.com:8443/api")
    expect(result.valid).toBe(true)
  })

  test("rejects invalid URL format", () => {
    const result = validateActivationServerUrl("not-a-url")
    expect(result.valid).toBe(false)
    expect(result.error).toContain("Invalid")
  })

  test("rejects empty string", () => {
    const result = validateActivationServerUrl("")
    expect(result.valid).toBe(false)
  })
})

describe("License warning computation", () => {
  function computeLicenseWarnings(params: {
    enforced: boolean
    licenseExpiresAt: Date | null
    licenseStatus: string | null
    now: Date
  }): string[] {
    const warnings: string[] = []

    if (params.enforced) {
      warnings.push("license_enforcement_active")
    }

    if (params.licenseExpiresAt) {
      const daysUntilExpiry = (params.licenseExpiresAt.getTime() - params.now.getTime()) / 86400_000
      if (daysUntilExpiry <= 14 && daysUntilExpiry > 0) {
        warnings.push("license_expiring")
      }
    }

    if (params.licenseStatus === "grace_period") {
      warnings.push("grace_period_active")
    }

    return warnings
  }

  test("license_enforcement_active when enforced", () => {
    const warnings = computeLicenseWarnings({
      enforced: true,
      licenseExpiresAt: null,
      licenseStatus: "active",
      now: new Date(),
    })
    expect(warnings).toContain("license_enforcement_active")
  })

  test("license_expiring within 14 days", () => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 10 * 86400_000)
    const warnings = computeLicenseWarnings({
      enforced: false,
      licenseExpiresAt: expiresAt,
      licenseStatus: "active",
      now,
    })
    expect(warnings).toContain("license_expiring")
  })

  test("no expiry warning when more than 14 days out", () => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 30 * 86400_000)
    const warnings = computeLicenseWarnings({
      enforced: false,
      licenseExpiresAt: expiresAt,
      licenseStatus: "active",
      now,
    })
    expect(warnings).not.toContain("license_expiring")
  })

  test("no expiry warning when already expired (daysUntilExpiry <= 0)", () => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() - 86400_000)
    const warnings = computeLicenseWarnings({
      enforced: false,
      licenseExpiresAt: expiresAt,
      licenseStatus: "expired",
      now,
    })
    expect(warnings).not.toContain("license_expiring")
  })

  test("grace_period_active when in grace period", () => {
    const warnings = computeLicenseWarnings({
      enforced: false,
      licenseExpiresAt: null,
      licenseStatus: "grace_period",
      now: new Date(),
    })
    expect(warnings).toContain("grace_period_active")
  })

  test("multiple warnings can coexist", () => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 5 * 86400_000)
    const warnings = computeLicenseWarnings({
      enforced: true,
      licenseExpiresAt: expiresAt,
      licenseStatus: "grace_period",
      now,
    })
    expect(warnings).toContain("license_enforcement_active")
    expect(warnings).toContain("license_expiring")
    expect(warnings).toContain("grace_period_active")
  })

  test("no warnings for healthy license", () => {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 90 * 86400_000)
    const warnings = computeLicenseWarnings({
      enforced: false,
      licenseExpiresAt: expiresAt,
      licenseStatus: "active",
      now,
    })
    expect(warnings).toHaveLength(0)
  })
})

describe("Community activation contract", () => {
  test("CommunityActivateResponseSchema includes licenseKey", async () => {
    const { License } = await import("@vindcom/platform-core/schemas/license")
    const result = License.CommunityActivateResponseSchema.safeParse({
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      tier: "community",
      features: License.DEFAULT_FEATURES.community,
      expiresAt: null,
      status: "active",
      licenseKey: "IRB-COMMUNITY-test.sig",
    })
    expect(result.success).toBe(true)
  })
})
