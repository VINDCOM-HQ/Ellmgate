import type { License } from "../schemas/license"
import type { SecurityConfig } from "../schemas/security-config"
import type { GatewayCanaryTokens } from "../schemas/security-config-disabled"
import type { CanarySettings } from "../schemas/canary-settings"
import type { MailSettings } from "../schemas/mail-settings"

export type SecurityPoliciesLicence = {
  readonly features: License.Features
}

export type StoredSecurityConfigRow = {
  readonly id: string
  readonly tenantId: string
  readonly enabled: boolean
  readonly secretScanning: unknown
  readonly injectionDetection: unknown
  readonly canaryTokens: unknown
  readonly customPatterns: unknown
  readonly termMasking: unknown
  readonly allowlist: unknown
  readonly pciProtection: unknown
  readonly piiProtection: unknown
  readonly shadowAiDiscovery: unknown
  readonly siemExportEnabled: boolean
  readonly siemExportWebhookUrl: string | null
  readonly siemExportIntervalMinutes: number
  readonly redactToolOutputSecrets?: boolean | null
  readonly allowOpenTelemetryExport?: boolean | null
  readonly allowOperationalLogExport?: boolean | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export type SecurityConfigView = Readonly<Record<string, unknown>>

export type SecurityConfigAuditEntry = {
  readonly resource: string
  readonly action: string
  readonly details: Record<string, unknown>
}

export type SecurityPoliciesConsoleHost = {
  readonly licenceFor: (tenantId: string) => Promise<SecurityPoliciesLicence>
  readonly isTableMissing: (error: unknown) => boolean
  readonly publishSecurityChanged: (tenantId: string) => void
  readonly auditDiff: (
    before: SecurityConfigView | null,
    after: SecurityConfigView,
    keys: readonly string[],
  ) => Record<string, unknown>
}

export type SecurityConfigReadInput = {
  readonly tenantId: string
  readonly licence: SecurityPoliciesLicence
}

export type SecurityConfigUpdateInput = {
  readonly tenantId: string
  readonly licence: SecurityPoliciesLicence
  readonly update: SecurityConfig.Update
  readonly audit: (entry: SecurityConfigAuditEntry) => Promise<void>
}

export type GatewayDlpConfigKey =
  | "pciProtection"
  | "piiProtection"
  | "termMasking"
  | "customPatterns"
  | "secretScanning"
  | "injectionDetection"
  | "allowlist"
  | "canaryTokens"

export type GatewayDlpConfig = Readonly<Record<GatewayDlpConfigKey, unknown>>

export type GatewayDlpSourceRow = Readonly<Partial<Record<GatewayDlpConfigKey | "enabled", unknown>>>

export type ConfigPackSectionResult = {
  created: number
  updated: number
  skipped: number
  errors: string[]
  notes?: string[]
}

export type SecurityConfigPackInput = {
  readonly tenantId: string
  readonly licence: SecurityPoliciesLicence
  readonly data: unknown
}

export type SecurityConfigPackHost = {
  readonly applySecurityRow: (tenantId: string, data: unknown) => Promise<ConfigPackSectionResult>
}

export type DlpEventCategory =
  | "secret_scanning"
  | "pci"
  | "pii"
  | "term_masking"
  | "custom_pattern"
  | "injection_detection"
  | "canary_token"

export type DlpEventAction = "block" | "redact" | "observe"

export type DlpEventListPosition = { readonly position: string; readonly id: string }

export type DlpEventListQuery = {
  readonly tenantId: string
  readonly days: number
  readonly limit: number
  readonly category: DlpEventCategory | null
  readonly before: DlpEventListPosition | null
}

export type DlpEventListRow = { readonly record: DlpEventRecord; readonly position: string }

export type DlpEventRecord = {
  readonly id: string
  readonly tenantId: string
  readonly occurredAt: Date
  readonly surface: string
  readonly category: string
  readonly action: string
  readonly matchCount: number
  readonly detail: Record<string, unknown>
  readonly actorId: string | null
  readonly integrationKeyId: string | null
  readonly requestId: string | null
  readonly sessionId: string | null
  readonly retentionExpiresAt: Date
}

export type DlpEventInput = {
  readonly tenantId: string
  readonly surface: string
  readonly category: DlpEventCategory
  readonly action: DlpEventAction
  readonly matchCount: number
  readonly actorId: string | null
  readonly integrationKeyId: string | null
  readonly requestId: string | null
  readonly sessionId: string | null
  readonly matchedKinds: readonly string[]
}

export type CanaryTokenKind = "system" | "decoy"

export type CanaryTokenStatus = "active" | "retired"

export type CanaryTokenView = {
  readonly id: string
  readonly kind: CanaryTokenKind
  readonly label: string
  readonly status: CanaryTokenStatus
  readonly createdAt: string
  readonly retiredAt: string | null
  readonly lastTrippedAt: string | null
  readonly tripCount: number
}

export type CanarySealer = {
  readonly seal: (tenantId: string, token: string) => Promise<string>
  readonly open: (tenantId: string, sealed: string) => Promise<string>
}

export type CanaryTripAction = "alert" | "block"

export type CanaryTripInput = {
  readonly tenantId: string
  readonly surface: string
  readonly action: CanaryTripAction
  readonly digests: readonly string[]
  readonly matchCount: number
  readonly actorId: string | null
  readonly integrationKeyId: string | null
  readonly requestId: string | null
  readonly sessionId: string | null
}

export type CanaryTripOutcome = {
  readonly matched: readonly CanaryTokenView[]
}

export type CanaryWebhookSealer = {
  readonly seal: (tenantId: string, secret: string) => Promise<string>
  readonly open: (tenantId: string, sealed: string) => Promise<string>
}

export type CanarySettingsChange = {
  readonly before: CanarySettings.Info
  readonly after: CanarySettings.Info
}

export type CanaryWebhookSecretRotation = {
  readonly secret: string
  readonly rotatedAt: string
}

export type CanaryTripNotice = {
  readonly tenantId: string
  readonly surface: string
  readonly action: CanaryTripAction
  readonly matchCount: number
  readonly tokens: readonly CanaryTokenView[]
  readonly requestId: string | null
  readonly sessionId: string | null
}

export type CanaryMailMessage = {
  readonly to: readonly string[]
  readonly subject: string
  readonly text: string
}

export type CanaryMailHost = {
  readonly recipients: (tenantId: string, userIds: readonly string[]) => Promise<readonly string[]>
  readonly send: (tenantId: string, message: CanaryMailMessage) => Promise<MailSettings.SendOutcome>
  readonly claim: (key: string, ttlMs: number) => Promise<boolean>
  readonly securityPageUrl: () => string | null
}

export type CanaryNotifyHost = {
  readonly sealer: CanaryWebhookSealer
  readonly mail: CanaryMailHost
  readonly reportFailure: (message: string, error: unknown) => void
}

export type CanaryNotificationsConsoleModule = {
  readonly canarySettings: (tenantId: string) => Promise<CanarySettings.Info>
  readonly updateCanarySettings: (
    tenantId: string,
    update: CanarySettings.Update,
    actorUserId: string | null,
  ) => Promise<CanarySettingsChange>
  readonly rotateCanaryWebhookSecret: (
    tenantId: string,
    sealer: CanaryWebhookSealer,
    actorUserId: string | null,
  ) => Promise<CanaryWebhookSecretRotation>
  readonly notifyCanaryTrip: (notice: CanaryTripNotice, host: CanaryNotifyHost) => Promise<void>
}

export type CanaryTokensConsoleModule = CanaryNotificationsConsoleModule & {
  readonly listCanaryTokens: (tenantId: string) => Promise<readonly CanaryTokenView[]>
  readonly createDecoyCanary: (
    tenantId: string,
    label: string,
    sealer: CanarySealer,
  ) => Promise<{ readonly token: CanaryTokenView; readonly value: string }>
  readonly rotateSystemCanary: (tenantId: string, sealer: CanarySealer) => Promise<CanaryTokenView>
  readonly revealDecoyCanary: (tenantId: string, id: string, sealer: CanarySealer) => Promise<string | null>
  readonly deleteCanaryToken: (tenantId: string, id: string) => Promise<"deleted" | "not_found" | "active_system">
  readonly gatewayCanaryTokens: (
    tenantId: string,
    settings: GatewayCanaryTokens,
    sealer: CanarySealer,
  ) => Promise<GatewayCanaryTokens>
  readonly recordCanaryTrip: (input: CanaryTripInput) => Promise<CanaryTripOutcome>
}

export type SecurityPoliciesConsoleModule = CanaryTokensConsoleModule & {
  readonly getConfig: (input: SecurityConfigReadInput, host: SecurityPoliciesConsoleHost) => Promise<SecurityConfigView>
  readonly updateConfig: (
    input: SecurityConfigUpdateInput,
    host: SecurityPoliciesConsoleHost,
  ) => Promise<SecurityConfigView>
  readonly gatewayDlpConfig: (
    licence: SecurityPoliciesLicence,
    row: GatewayDlpSourceRow | undefined,
  ) => GatewayDlpConfig
  readonly agentSecurity: (
    licence: SecurityPoliciesLicence,
    row: StoredSecurityConfigRow | undefined,
  ) => SecurityConfig.Managed
  readonly applyConfigPackSection: (
    input: SecurityConfigPackInput,
    host: SecurityPoliciesConsoleHost & SecurityConfigPackHost,
  ) => Promise<ConfigPackSectionResult>
  readonly listDlpEvents: (query: DlpEventListQuery) => Promise<readonly DlpEventListRow[]>
  readonly recordDlpEvent: (input: DlpEventInput) => Promise<void>
  readonly configAuditShape: (
    tenantId: string,
    host: SecurityPoliciesConsoleHost,
  ) => Promise<Readonly<Record<string, unknown>> | null>
}
