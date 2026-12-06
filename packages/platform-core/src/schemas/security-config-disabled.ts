import type { SecurityConfig } from "./security-config"
import { ShadowAiSettings } from "./shadow-ai-settings"
import type { GatewayDlpConfig } from "../enterprise-contracts/security-policies"

export type DisabledSecurityPolicies = Omit<
  SecurityConfig.Info,
  "id" | "tenantId" | "createdAt" | "updatedAt" | "storeTraceSpans"
>

export function disabledSecurityPolicies(): DisabledSecurityPolicies {
  return {
    enabled: false,
    secretScanning: { enabled: false, action: "redact" },
    injectionDetection: { enabled: false, action: "warn", sensitivity: "medium" },
    canaryTokens: { enabled: false },
    allowlist: [],
    customPatterns: [],
    termMasking: { enabled: false, terms: [] },
    pciProtection: { enabled: false, action: "redact", validateLuhn: true },
    piiProtection: { enabled: false, action: "redact" },
    shadowAiDiscovery: ShadowAiSettings.DISABLED,
    redactToolOutputSecrets: false,
    allowOpenTelemetryExport: false,
    allowOperationalLogExport: false,
    allowObservabilityContentAccess: false,
    siemExportEnabled: false,
    siemExportWebhookUrl: null,
    siemExportIntervalMinutes: 60,
  }
}

export function disabledGatewayDlpConfig(): GatewayDlpConfig {
  const disabled = disabledSecurityPolicies()
  return {
    pciProtection: disabled.pciProtection,
    piiProtection: disabled.piiProtection,
    termMasking: disabled.termMasking,
    customPatterns: disabled.customPatterns,
    secretScanning: disabled.secretScanning,
    injectionDetection: disabled.injectionDetection,
    allowlist: disabled.allowlist,
    canaryTokens: disabledGatewayCanaryTokens(),
  }
}

export type GatewayCanaryTokens = {
  readonly enabled: boolean
  readonly action: SecurityConfig.CanaryAction
  readonly plant: string | null
  readonly digests: readonly string[]
}

export function disabledGatewayCanaryTokens(): GatewayCanaryTokens {
  return { enabled: false, action: "alert", plant: null, digests: [] }
}
