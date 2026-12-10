import type { SecurityConfig } from "@vindcom/platform-core/schemas/security-config"
import type { ManagedConfigSections } from "@vindcom/platform-core/config/managed-config-v2-sections"
import type { StoredSecurityConfigRow } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { ShadowAiSettings } from "@vindcom/platform-core/schemas/shadow-ai-settings"
import { hasLicenseFeature, type EffectiveLicenseContext } from "./license-features"
import { disabledSecurityPolicies } from "./license-guard-pure"
import { loadOptionalSecurityPolicies } from "#lib/server/enterprise/loaders/security-policies.ts"

export function agentSecuritySection(config: SecurityConfig.Managed): ManagedConfigSections.Security {
  return {
    enabled: config.enabled,
    secretScanning: { enabled: config.secretScanning.enabled, action: config.secretScanning.action },
    injectionDetection: {
      enabled: config.injectionDetection.enabled,
      action: config.injectionDetection.action,
      sensitivity: config.injectionDetection.sensitivity,
    },
    canaryTokens: { enabled: config.canaryTokens.enabled },
    allowlist: [...config.allowlist],
    customPatterns: config.customPatterns.map(({ name, regex, severity, action }) => ({
      name,
      regex,
      severity,
      action,
    })),
    termMasking: {
      enabled: config.termMasking.enabled,
      terms: config.termMasking.terms.map(({ term, replacement, caseSensitive }) => ({
        term,
        replacement,
        caseSensitive,
      })),
    },
    pciProtection: {
      enabled: config.pciProtection.enabled,
      action: config.pciProtection.action,
      validateLuhn: config.pciProtection.validateLuhn,
    },
    piiProtection: { enabled: config.piiProtection.enabled, action: config.piiProtection.action },
    shadowAiDiscovery: ShadowAiSettings.delivered(ShadowAiSettings.normalise(config.shadowAiDiscovery)),
    allowOpenTelemetryExport: config.allowOpenTelemetryExport,
    allowOperationalLogExport: config.allowOperationalLogExport,
    allowObservabilityContentAccess: config.allowObservabilityContentAccess,
    redactToolOutputSecrets: config.redactToolOutputSecrets,
  }
}

export async function buildLicensedAgentSecurity(
  ctx: EffectiveLicenseContext,
  row: StoredSecurityConfigRow | undefined,
): Promise<ManagedConfigSections.Security> {
  if (!hasLicenseFeature(ctx, "basicSecretScanning")) return agentSecuritySection(disabledSecurityPolicies())
  const policies = await loadOptionalSecurityPolicies()
  const security = policies ? policies.agentSecurity({ features: ctx.features }, row) : disabledSecurityPolicies()
  return agentSecuritySection(security)
}

type AdvisorRow = {
  enabled: boolean
  sensitivity: string
  checkCategories: unknown
  safeCommandCategories: unknown
  model: string | null
  maxTokens: number
  highRiskTools?: unknown
}

export function buildLicensedAgentAdvisor(
  ctx: EffectiveLicenseContext,
  row: AdvisorRow | undefined,
  roleOverrides: AdvisorConfig.RoleOverride[],
): AdvisorConfig.Managed | undefined {
  if (!hasLicenseFeature(ctx, "advisor") || !row) {
    return undefined
  }

  const base: AdvisorConfig.Managed = {
    enabled: row.enabled,
    sensitivity: row.sensitivity as AdvisorConfig.Sensitivity,
    checkCategories: (row.checkCategories ?? []) as AdvisorConfig.CheckCategory[],
    safeCommandCategories: (row.safeCommandCategories ?? []) as AdvisorConfig.SafeCommandCategory[],
    model: row.model,
    maxTokens: row.maxTokens,
    highRiskTools: AdvisorConfig.parseStoredHighRiskTools(row.highRiskTools),
  }

  return roleOverrides.reduce((cfg, override) => AdvisorConfig.mergeWithRoleOverride(cfg, override), base)
}
