import { ShadowAiSettings } from "@vindcom/platform-core/schemas/shadow-ai-settings"
import { beforeEach, describe, expect, it, mock } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import type {
  SecurityPoliciesConsoleModule,
  SecurityPoliciesLicence,
  StoredSecurityConfigRow,
} from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type { EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"

let editionPresent = false
let editionBroken = false
const agentSecurityCalls: Array<{ licence: SecurityPoliciesLicence; row: StoredSecurityConfigRow | undefined }> = []

const moduleSecurity: SecurityConfig.Managed = { ...SecurityConfig.DEFAULTS, allowlist: ["from-module.example"] }

const fakeModule: Pick<SecurityPoliciesConsoleModule, "agentSecurity"> = {
  agentSecurity: (licence, row) => {
    agentSecurityCalls.push({ licence, row })
    return moduleSecurity
  },
}

const actualLoader = await import("#lib/server/enterprise/loaders/security-policies.ts")
mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  ...actualLoader,
  loadOptionalSecurityPolicies: async () => {
    if (editionBroken) throw new ApiError(503, actualLoader.SECURITY_POLICIES_UNAVAILABLE_MESSAGE)
    return editionPresent ? fakeModule : null
  },
}))

const { buildLicensedAgentSecurity } = await import("#lib/server/license-agent-config.ts")

function context(features: License.Features): EffectiveLicenseContext {
  return { features } as EffectiveLicenseContext
}

const enterprise = context(License.DEFAULT_FEATURES.enterprise)
const community = context(License.DEFAULT_FEATURES.community)

function everythingOnRow(): StoredSecurityConfigRow {
  return {
    id: "b0000000-0000-1000-8000-000000000001",
    tenantId: "a0000000-0000-1000-8000-000000000001",
    enabled: true,
    secretScanning: { enabled: true, action: "block" },
    injectionDetection: { enabled: true, action: "block", sensitivity: "high" },
    canaryTokens: { enabled: true },
    customPatterns: [{ id: "p1", name: "x", regex: "y", severity: "high", action: "redact" }],
    termMasking: { enabled: true, terms: [] },
    allowlist: ["ok.example"],
    pciProtection: { enabled: true, action: "redact", validateLuhn: true },
    piiProtection: { enabled: true, action: "redact" },
    shadowAiDiscovery: { enabled: true, scanIntervalMinutes: 30 },
    siemExportEnabled: true,
    siemExportWebhookUrl: null,
    siemExportIntervalMinutes: 60,
    redactToolOutputSecrets: true,
    allowOpenTelemetryExport: true,
    allowOperationalLogExport: true,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
  }
}

function expectDisabled(managed: ManagedConfigSections.Security) {
  expect(ManagedConfigSections.Security.safeParse(managed).success).toBe(true)
  expect(managed.enabled).toBe(false)
  expect(managed.secretScanning.enabled).toBe(false)
  expect(managed.injectionDetection.enabled).toBe(false)
  expect(managed.canaryTokens.enabled).toBe(false)
  expect(managed.allowlist).toEqual([])
  expect(managed.customPatterns).toEqual([])
  expect(managed.termMasking.enabled).toBe(false)
  expect(managed.pciProtection.enabled).toBe(false)
  expect(managed.piiProtection.enabled).toBe(false)
  expect(managed.shadowAiDiscovery.enabled).toBe(false)
  expect(managed.redactToolOutputSecrets).toBe(false)
  expect(managed.allowOpenTelemetryExport).toBe(false)
  expect(managed.allowOperationalLogExport).toBe(false)
  expect(managed.allowObservabilityContentAccess).toBe(false)
}

beforeEach(() => {
  editionPresent = false
  editionBroken = false
  agentSecurityCalls.length = 0
})

describe("the redactToolOutputSecrets schema default", () => {
  it("is on in the stored, managed and default shapes", () => {
    expect(SecurityConfig.DEFAULTS.redactToolOutputSecrets).toBe(true)
    const { redactToolOutputSecrets: _omitted, ...withoutField } = SecurityConfig.DEFAULTS
    expect(SecurityConfig.Managed.parse(withoutField).redactToolOutputSecrets).toBe(true)
  })

  it("accepts only a boolean on update", () => {
    expect(SecurityConfig.Update.safeParse({ redactToolOutputSecrets: false }).success).toBe(true)
    expect(SecurityConfig.Update.safeParse({ redactToolOutputSecrets: "yes" }).success).toBe(false)
  })
})

describe("buildLicensedAgentSecurity", () => {
  it("sends a Community tenant a fully disabled block even with the module installed", async () => {
    editionPresent = true
    expectDisabled(await buildLicensedAgentSecurity(community, undefined))
    expectDisabled(await buildLicensedAgentSecurity(community, everythingOnRow()))
    expect(agentSecurityCalls).toEqual([])
  })

  it("sends an unactivated deployment a fully disabled block", async () => {
    editionPresent = true
    expectDisabled(await buildLicensedAgentSecurity(context(License.UNLICENSED_FEATURES), everythingOnRow()))
    expect(agentSecurityCalls).toEqual([])
  })

  it("sends a licensed tenant a fully disabled block without throwing when the module is absent", async () => {
    expectDisabled(await buildLicensedAgentSecurity(enterprise, undefined))
    expectDisabled(await buildLicensedAgentSecurity(enterprise, everythingOnRow()))
  })

  it("delegates a licensed tenant to the module with the licence features and the stored row", async () => {
    editionPresent = true
    const row = everythingOnRow()
    const section = await buildLicensedAgentSecurity(enterprise, row)
    expect(section).toEqual({
      ...moduleSecurity,
      shadowAiDiscovery: ShadowAiSettings.delivered(moduleSecurity.shadowAiDiscovery),
    })
    expect(Object.keys(section.shadowAiDiscovery.sources).includes("mcpServers")).toBe(
      moduleSecurity.shadowAiDiscovery.enabled,
    )
    expect(agentSecurityCalls).toEqual([{ licence: { features: License.DEFAULT_FEATURES.enterprise }, row }])
  })

  it("propagates a 503 instead of the disabled block when the installed module fails to load", async () => {
    editionBroken = true
    await expect(buildLicensedAgentSecurity(enterprise, everythingOnRow())).rejects.toMatchObject({ status: 503 })
  })

  it("sends exactly the closed agent security section, without console-only SIEM settings", async () => {
    editionPresent = true
    const security = await buildLicensedAgentSecurity(enterprise, everythingOnRow())
    expect(ManagedConfigSections.Security.safeParse(security).success).toBe(true)
    expect(security).not.toHaveProperty("siemExportEnabled")
    expect(await buildLicensedAgentSecurity(community, undefined)).not.toHaveProperty("siemExportWebhookUrl")
  })

  it("never carries the retired vulnerability scanning block", async () => {
    expect(await buildLicensedAgentSecurity(community, undefined)).not.toHaveProperty("vulnerabilityScanning")
  })
})
