import { z } from "zod"
import { LicenseStanding } from "./license-standing"

export namespace License {
  export const TierValues = LicenseStanding.TierValues
  export type Tier = LicenseStanding.Tier
  export const TierSchema = LicenseStanding.TierSchema

  export const IssuedTierValues = TierValues
  export type IssuedTier = Tier
  export const IssuedTierSchema = TierSchema

  export const DEFAULT_TIER: Tier = "community"

  export const MAX_LICENSE_KEY_LENGTH = 4096
  export const LicenseKeySchema = z.string().trim().min(1).max(MAX_LICENSE_KEY_LENGTH)

  const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"])

  export function isHttpUrl(value: string): boolean {
    try {
      return HTTP_PROTOCOLS.has(new URL(value).protocol)
    } catch {
      return false
    }
  }

  export const HttpUrlSchema = z.string().url().max(2048).refine(isHttpUrl, { message: "URL must use http or https" })

  export const MAX_SEAT_COUNT = 2_147_483_647
  export const MAX_AGENT_REGISTRATIONS = 1000
  export const MAX_ADMIN_CONSOLE_VERSION_LENGTH = 64

  const SINGLE_LINE_FORBIDDEN = /[\u0000-\u001f\u007f]/
  const MULTI_LINE_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
  export const CONTROL_CHARACTER_MESSAGE = "must not contain NUL or control characters"

  export type SafeTextOptions = { readonly min?: number; readonly multiline?: boolean }

  export function SafeText(max: number, options: SafeTextOptions = {}) {
    const forbidden = options.multiline ? MULTI_LINE_FORBIDDEN : SINGLE_LINE_FORBIDDEN
    return z
      .string()
      .min(options.min ?? 1)
      .max(max)
      .refine((value) => !forbidden.test(value), { message: CONTROL_CHARACTER_MESSAGE })
  }

  export const MAX_NAME_LENGTH = 256
  export const MAX_IP_LENGTH = 45
  export const MAX_REASON_LENGTH = 500
  export const MAX_NOTES_LENGTH = 2000

  const NameSchema = SafeText(MAX_NAME_LENGTH)
  const ConsoleIpSchema = SafeText(MAX_IP_LENGTH)
  const ConsoleVersionSchema = SafeText(MAX_ADMIN_CONSOLE_VERSION_LENGTH, { min: 0 })
  const ReasonSchema = SafeText(MAX_REASON_LENGTH, { multiline: true })

  export const StatusValues = LicenseStanding.StatusValues
  export type Status = LicenseStanding.Status
  export const StatusSchema = LicenseStanding.StatusSchema

  export const ActivationStatusValues = ["active", "suspended", "expired", "revoked", "deactivated"] as const
  export type ActivationStatus = (typeof ActivationStatusValues)[number]
  export const ActivationStatusSchema = z.enum(ActivationStatusValues)

  export const KeyPayloadSchema = z.object({
    tenantId: z.string().uuid(),
    tier: TierSchema,
    maxSeats: z.number().int().min(1).optional(),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime().nullable(),
  })
  export type KeyPayload = z.infer<typeof KeyPayloadSchema>

  export const FeaturesSchema = z
    .object({
      consoleAssistant: z.boolean().optional(),
      basicSecretScanning: z.boolean().optional(),
      oidcSso: z.boolean().optional(),
      ssoEntra: z.boolean().optional(),
      siemExport: z.boolean().optional(),
      auditExport: z.boolean().optional(),
      sessionObservability: z.boolean().optional(),
      observabilityExplore: z.boolean().optional(),
      observabilityLogs: z.boolean().optional(),
      observabilityAlerts: z.boolean().optional(),
      auditTrail: z.boolean().optional(),
      advisor: z.boolean().optional(),
      dataProtection: z.boolean().optional(),
      shadowAi: z.boolean().optional(),
      prioritySupport: z.boolean().optional(),
      customModels: z.boolean().optional(),
      hiveMind: z.boolean().optional(),
      webThreatFeeds: z.boolean().optional(),
      botHosts: z.boolean().optional(),
      evaluations: z.boolean().optional(),
      gatewayRequestLog: z.boolean().optional(),
      documentRendering: z.boolean().optional(),
    })
    .passthrough()
  export type Features = z.infer<typeof FeaturesSchema>

  export type FeatureFlagKey = keyof Pick<
    Features,
    | "consoleAssistant"
    | "basicSecretScanning"
    | "oidcSso"
    | "siemExport"
    | "auditExport"
    | "sessionObservability"
    | "observabilityExplore"
    | "observabilityLogs"
    | "observabilityAlerts"
    | "auditTrail"
    | "advisor"
    | "dataProtection"
    | "shadowAi"
    | "prioritySupport"
    | "customModels"
    | "hiveMind"
    | "webThreatFeeds"
    | "botHosts"
    | "evaluations"
    | "gatewayRequestLog"
    | "documentRendering"
  >

  export const FEATURE_CATALOG: ReadonlyArray<{
    key: FeatureFlagKey
    label: string
    minTier: Tier
    description: string
  }> = [
    {
      key: "consoleAssistant",
      label: "Console assistant",
      minTier: "community",
      description: "In-console AI assistant for administrators",
    },
    {
      key: "customModels",
      label: "Advanced models",
      minTier: "enterprise",
      description: "Advanced per-model options beyond the small-model and reasoning settings",
    },
    {
      key: "oidcSso",
      label: "OIDC / SSO",
      minTier: "enterprise",
      description: "Enterprise identity provider integration",
    },
    {
      key: "siemExport",
      label: "SIEM and log export",
      minTier: "enterprise",
      description:
        "Device and gateway app logs collected centrally in the console, observability retention settings, OpenTelemetry export and SIEM webhooks",
    },
    {
      key: "auditExport",
      label: "Audit export",
      minTier: "enterprise",
      description:
        "Audit events written to the Windows Event Log, macOS unified log or Linux journal and syslog for your security tools, and audit events in the scheduled SIEM export",
    },
    {
      key: "sessionObservability",
      label: "Session activity",
      minTier: "enterprise",
      description: "Per-session observability dashboards: token, cost, latency, tool-call and error rollups",
    },
    {
      key: "observabilityExplore",
      label: "Observability explore",
      minTier: "enterprise",
      description: "Cross-source in-console search over sessions, usage, traces, logs and audit events",
    },
    {
      key: "observabilityLogs",
      label: "Centralised operational logs",
      minTier: "enterprise",
      description: "Device, gateway and admin console logs searched in the console by text, service, level and time",
    },
    {
      key: "observabilityAlerts",
      label: "Observability alerts",
      minTier: "enterprise",
      description: "Threshold alert rules with scheduled evaluation, cooldowns, and webhook delivery",
    },
    {
      key: "auditTrail",
      label: "Audit trail",
      minTier: "enterprise",
      description:
        "Audit trail hash-chain verification and agent gap reports (every edition records audit events and lists them on the Audit Log page)",
    },
    {
      key: "advisor",
      label: "Advisor",
      minTier: "enterprise",
      description: "Real-time command and policy guidance for agents",
    },
    {
      key: "dataProtection",
      label: "Advanced data protection",
      minTier: "enterprise",
      description: "PII, PAN/PCI, term masking, and custom patterns",
    },
    {
      key: "shadowAi",
      label: "Shadow AI discovery",
      minTier: "enterprise",
      description: "Passive discovery of unsanctioned AI coding tools on agent hosts",
    },
    {
      key: "basicSecretScanning",
      label: "Security policies",
      minTier: "enterprise",
      description:
        "Secret scanning, prompt injection detection, allowlists, canary tokens and tool auto-approval policies",
    },
    {
      key: "prioritySupport",
      label: "Priority support",
      minTier: "enterprise",
      description: "Priority vendor support entitlement",
    },
    {
      key: "hiveMind",
      label: "HiveMind Wiki",
      minTier: "enterprise",
      description:
        "Coming soon: an LLM wiki of governed, department-scoped knowledge from consented sessions and approved sources",
    },
    {
      key: "webThreatFeeds",
      label: "Web threat feeds",
      minTier: "enterprise",
      description: "Import live threat intelligence feeds that block malicious domains for web access",
    },
    {
      key: "botHosts",
      label: "Bot hosts",
      minTier: "enterprise",
      description: "Teams, Slack and Discord bots that run each message as the staff member who sent it",
    },
    {
      key: "evaluations",
      label: "Evaluations",
      minTier: "enterprise",
      description: "Evaluation suites, cases, scheduled runs, baselines and run comparison against configured models",
    },
    {
      key: "gatewayRequestLog",
      label: "Gateway request log",
      minTier: "enterprise",
      description: "Recording and browsing of the per-request gateway log and its usage rollups",
    },
    {
      key: "documentRendering",
      label: "Document rendering",
      minTier: "enterprise",
      description: "PDF documents laid out like the Word document, and page previews the agent checks its work against",
    },
  ]

  export const ENTERPRISE_NAV_ROUTES: ReadonlyArray<{ href: string; feature: FeatureFlagKey }> = [
    { href: "/advisor", feature: "advisor" },
    { href: "/observability/logs", feature: "observabilityLogs" },
    { href: "/observability/explore", feature: "observabilityExplore" },
    { href: "/observability/sessions", feature: "sessionObservability" },
    { href: "/observability/alerts", feature: "observabilityAlerts" },
    { href: "/observability/traces", feature: "siemExport" },
    { href: "/audit-trail", feature: "auditTrail" },
    { href: "/shadow-ai", feature: "shadowAi" },
    { href: "/security", feature: "basicSecretScanning" },
    { href: "/identity-provider", feature: "oidcSso" },
    { href: "/wiki", feature: "hiveMind" },
    { href: "/bot-hosts", feature: "botHosts" },
    { href: "/evals", feature: "evaluations" },
    { href: "/gateway-ops", feature: "gatewayRequestLog" },
  ]

  export const COMMUNITY_NAV_ROUTES: ReadonlyArray<{ href: string; feature: FeatureFlagKey }> = [
    { href: "/console-assistant", feature: "consoleAssistant" },
  ]

  export const ActivationRequestSchema = z.object({
    licenseKey: LicenseKeySchema,
    registrantEmail: z.string().email().max(320),
    companyName: NameSchema,
    adminConsoleIp: ConsoleIpSchema.optional(),
    adminConsoleUrl: HttpUrlSchema.optional(),
    adminConsoleVersion: ConsoleVersionSchema.optional(),
  })
  export type ActivationRequest = z.infer<typeof ActivationRequestSchema>

  export const ActivationAttributionRecordSchema = z.object({
    ipAddress: z.string().min(1).max(45),
    geoRegion: z.string().min(1).max(128),
    geoLocationLabel: z.string().min(1).max(256),
    companyName: z.string().min(1).max(256),
    registrantEmail: z.string().email().max(320),
    adminConsoleIp: z.string().min(1).max(45).optional(),
    adminConsoleUrl: HttpUrlSchema.optional(),
    adminConsoleVersion: z.string().max(MAX_ADMIN_CONSOLE_VERSION_LENGTH).optional(),
    capturedAt: z.string().datetime(),
  })
  export type ActivationAttributionRecord = z.infer<typeof ActivationAttributionRecordSchema>

  export const ActivationResponseSchema = z.object({
    tenantId: z.string().uuid(),
    tier: TierSchema,
    maxSeats: z.number().int().min(1).optional(),
    features: FeaturesSchema,
    expiresAt: z.string().datetime().nullable(),
    status: StatusSchema,
    attribution: ActivationAttributionRecordSchema.optional(),
  })
  export type ActivationResponse = z.infer<typeof ActivationResponseSchema>

  export const CommunityActivateRequestSchema = z.object({
    registrantEmail: z.string().email().max(320),
    companyName: NameSchema,
    adminConsoleIp: ConsoleIpSchema.optional(),
    adminConsoleUrl: HttpUrlSchema.optional(),
    adminConsoleVersion: ConsoleVersionSchema.optional(),
  })
  export type CommunityActivateRequest = z.infer<typeof CommunityActivateRequestSchema>

  export const CommunityActivateResponseSchema = ActivationResponseSchema.extend({
    licenseKey: z.string().min(1),
    tenantApiKey: z.string().min(1).optional(),
    attribution: ActivationAttributionRecordSchema.optional(),
  })
  export type CommunityActivateResponse = z.infer<typeof CommunityActivateResponseSchema>

  export const SelfRegisterRequestSchema = z.object({
    tenantId: z.string().uuid(),
    tenantName: NameSchema,
    registrationToken: z.string().regex(/^[0-9a-f]{64}$/i),
  })
  export type SelfRegisterRequest = z.infer<typeof SelfRegisterRequestSchema>

  export const SelfRegisterResponseSchema = z.object({
    tenantId: z.string().uuid(),
    tenantApiKey: z.string().min(1),
  })
  export type SelfRegisterResponse = z.infer<typeof SelfRegisterResponseSchema>

  export const CommunitySelfRegisterRequestSchema = SelfRegisterRequestSchema.extend({
    registrantEmail: z.string().email().max(320),
    adminConsoleIp: ConsoleIpSchema.optional(),
    adminConsoleUrl: HttpUrlSchema.optional(),
    adminConsoleVersion: ConsoleVersionSchema.optional(),
  })
  export type CommunitySelfRegisterRequest = z.infer<typeof CommunitySelfRegisterRequestSchema>

  export const HeartbeatRequestSchema = z.object({
    licenseKey: LicenseKeySchema,
    tenantId: z.string().uuid(),
    currentSeatCount: z.number().int().min(0).max(MAX_SEAT_COUNT).optional(),
    agentRegistrations: z
      .array(
        z.object({
          userId: SafeText(MAX_NAME_LENGTH, { min: 0 }),
          hostname: SafeText(MAX_NAME_LENGTH, { min: 0 }),
          lastSeen: z.string().datetime(),
        }),
      )
      .max(MAX_AGENT_REGISTRATIONS)
      .optional(),
    adminConsoleVersion: ConsoleVersionSchema.optional(),
    sentAt: z.string().datetime().optional(),
  })
  export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>

  export const HeartbeatWarningValues = ["license_expiring", "grace_period_active"] as const
  export type HeartbeatWarning = (typeof HeartbeatWarningValues)[number]
  export const HeartbeatWarningSchema = z.enum(HeartbeatWarningValues)

  export const HeartbeatResponseSchema = z.object({
    status: StatusSchema,
    maxSeats: z.number().int().min(1).optional(),
    currentSeats: z.number().int().min(0).optional(),
    expiresAt: z.string().datetime().nullable(),
    warnings: z.array(HeartbeatWarningSchema),
    gracePeriodUntil: z.string().datetime().nullable(),
    features: FeaturesSchema.optional(),
  })
  export type HeartbeatResponse = z.infer<typeof HeartbeatResponseSchema>

  export const DeactivationRequestSchema = z.object({
    licenseKey: LicenseKeySchema.optional(),
    reason: ReasonSchema.optional(),
  })
  export type DeactivationRequest = z.infer<typeof DeactivationRequestSchema>

  export const StatusResponseSchema = z.object({
    tier: TierSchema,
    status: StatusSchema,
    maxSeats: z.number().int().min(1).optional(),
    activatedSeats: z.number().int().min(0).optional(),
    features: FeaturesSchema,
    expiresAt: z.string().datetime().nullable(),
    gracePeriodUntil: z.string().datetime().nullable(),
    activatedAt: z.string().datetime().nullable(),
    lastHeartbeatAt: z.string().datetime().nullable(),
  })
  export type StatusResponse = z.infer<typeof StatusResponseSchema>

  export const AgentLicenseInfoSchema = z.object({
    tier: TierSchema,
    features: FeaturesSchema.optional(),
    expiresAt: z.string().datetime().nullable(),
    status: StatusSchema,
    warnings: z.array(HeartbeatWarningSchema),
    gracePeriodUntil: z.string().datetime().nullable(),
  })
  export type AgentLicenseInfo = z.infer<typeof AgentLicenseInfoSchema>

  export const IssueRequestSchema = z.object({
    tenantId: z.string().uuid(),
    tier: IssuedTierSchema,
    expiresAt: z.string().datetime().nullable().optional(),
    features: FeaturesSchema.optional(),
  })
  export type IssueRequest = z.infer<typeof IssueRequestSchema>

  export const RevokeRequestSchema = z.object({
    licenseKeyId: z.string().uuid(),
    reason: z.string().min(1).max(500),
  })
  export type RevokeRequest = z.infer<typeof RevokeRequestSchema>

  export const CreateTenantRequestSchema = z.object({
    name: z.string().min(1).max(256),
    externalTenantId: z.string().uuid().optional(),
    tenantId: z.string().uuid().optional(),
  })
  export type CreateTenantRequest = z.infer<typeof CreateTenantRequestSchema>

  export const UpdateTenantRequestSchema = z.object({
    name: z.string().min(1).max(256).optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  export type UpdateTenantRequest = z.infer<typeof UpdateTenantRequestSchema>

  export const VerifyRequestSchema = z.object({
    licenseKey: LicenseKeySchema,
  })
  export type VerifyRequest = z.infer<typeof VerifyRequestSchema>

  export const VerifyReasonValues = [
    "grace_period",
    "suspended",
    "invalid_signature",
    "unknown_key",
    "tenant_mismatch",
    "unsupported_tier",
    "not_active_on_server",
    "revoked",
    "expired",
    "no_active_activation",
  ] as const
  export type VerifyReason = (typeof VerifyReasonValues)[number]
  export const VerifyReasonSchema = z.enum(VerifyReasonValues)

  export const VerifyResponseSchema = z.object({
    valid: z.boolean(),
    tier: TierSchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    reason: VerifyReasonSchema.optional(),
  })
  export type VerifyResponse = z.infer<typeof VerifyResponseSchema>

  export const EnterpriseLicenseRequestPayloadSchema = z.object({
    tenantId: z.string().uuid(),
    tenantName: NameSchema,
    registrationToken: z.string().regex(/^[0-9a-f]{64}$/i),
    registrantEmail: z.string().email().max(320),
    adminConsoleIp: ConsoleIpSchema.optional(),
    adminConsoleUrl: HttpUrlSchema.optional(),
    adminConsoleVersion: ConsoleVersionSchema.optional(),
    notes: SafeText(MAX_NOTES_LENGTH, { min: 0, multiline: true }).optional(),
  })
  export type EnterpriseLicenseRequestPayload = z.infer<typeof EnterpriseLicenseRequestPayloadSchema>

  export const MAX_ENVELOPE_ENCRYPTED_KEY_LENGTH = 1024
  export const MAX_ENVELOPE_CIPHERTEXT_LENGTH = 16384
  export const ENVELOPE_IV_PATTERN = /^[A-Za-z0-9+/]{16}$/

  export const EncryptedRequestEnvelopeSchema = z.object({
    keyId: z.string().min(1).max(128),
    encryptedKey: z.string().min(1).max(MAX_ENVELOPE_ENCRYPTED_KEY_LENGTH),
    iv: z.string().regex(ENVELOPE_IV_PATTERN),
    ciphertext: z.string().min(1).max(MAX_ENVELOPE_CIPHERTEXT_LENGTH),
  })
  export type EncryptedRequestEnvelope = z.infer<typeof EncryptedRequestEnvelopeSchema>

  export const SubmitEnterpriseLicenseRequestSchema = EncryptedRequestEnvelopeSchema
  export type SubmitEnterpriseLicenseRequest = z.infer<typeof SubmitEnterpriseLicenseRequestSchema>

  export const EnterpriseLicenseRequestSubmitResponseSchema = z.object({
    requestId: z.string().uuid(),
    status: z.literal("pending"),
  })
  export type EnterpriseLicenseRequestSubmitResponse = z.infer<typeof EnterpriseLicenseRequestSubmitResponseSchema>

  export const RequestEncryptionKeyResponseSchema = z.object({
    keyId: z.string().min(1).max(128),
    publicKey: z.string().min(1),
  })
  export type RequestEncryptionKeyResponse = z.infer<typeof RequestEncryptionKeyResponseSchema>

  export const LicenseRequestStatusValues = ["pending", "rejected", "key_issued"] as const
  export type LicenseRequestStatus = (typeof LicenseRequestStatusValues)[number]
  export const LicenseRequestStatusSchema = z.enum(LicenseRequestStatusValues)

  export const LicenseRequestRecordSchema = z.object({
    id: z.string().uuid(),
    status: LicenseRequestStatusSchema,
    externalTenantId: z.string().uuid(),
    tenantId: z.string().uuid().nullable(),
    companyName: z.string(),
    registrantEmail: z.string().email(),
    adminConsoleIp: z.string().nullable(),
    adminConsoleUrl: z.string().nullable(),
    adminConsoleVersion: z.string().nullable(),
    notes: z.string().nullable(),
    licenseKeyId: z.string().uuid().nullable(),
    rejectionReason: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  export type LicenseRequestRecord = z.infer<typeof LicenseRequestRecordSchema>

  export const RejectLicenseRequestSchema = z.object({
    reason: z.string().min(1).max(500),
  })
  export type RejectLicenseRequest = z.infer<typeof RejectLicenseRequestSchema>

  export const IssueLicenseRequestSchema = z.object({
    expiresAt: z.string().datetime().nullable().optional(),
  })
  export type IssueLicenseRequest = z.infer<typeof IssueLicenseRequestSchema>

  export const GRACE_PERIOD_DAYS = 7
  export const EXPIRY_WARNING_DAYS = 14
  export const UNLIMITED_SEATS = 999_999
  export const MS_PER_DAY = 86_400_000
  export const KEY_PREFIX = "ELLM"
  export const LEGACY_KEY_PREFIXES = ["IRB"] as const

  export const UNLICENSED_FEATURES: Features = {
    consoleAssistant: false,
    basicSecretScanning: false,
    oidcSso: false,
    ssoEntra: false,
    siemExport: false,
    auditExport: false,
    sessionObservability: false,
    observabilityExplore: false,
    observabilityLogs: false,
    observabilityAlerts: false,
    auditTrail: false,
    advisor: false,
    dataProtection: false,
    shadowAi: false,
    prioritySupport: false,
    customModels: false,
    hiveMind: false,
    webThreatFeeds: false,
    botHosts: false,
    evaluations: false,
    gatewayRequestLog: false,
    documentRendering: false,
  }

  export const DEFAULT_FEATURES: Record<Tier, Features> = {
    community: {
      consoleAssistant: true,
      basicSecretScanning: false,
      oidcSso: false,
      ssoEntra: false,
      siemExport: false,
      auditExport: false,
      sessionObservability: false,
      observabilityExplore: false,
      observabilityLogs: false,
      observabilityAlerts: false,
      auditTrail: false,
      advisor: false,
      dataProtection: false,
      shadowAi: false,
      prioritySupport: false,
      customModels: false,
      hiveMind: false,
      webThreatFeeds: false,
      botHosts: false,
      evaluations: false,
      gatewayRequestLog: false,
      documentRendering: false,
    },
    enterprise: {
      consoleAssistant: true,
      basicSecretScanning: true,
      oidcSso: true,
      ssoEntra: true,
      siemExport: true,
      auditExport: true,
      sessionObservability: true,
      observabilityExplore: true,
      observabilityLogs: true,
      observabilityAlerts: true,
      auditTrail: true,
      advisor: true,
      dataProtection: true,
      shadowAi: true,
      prioritySupport: true,
      customModels: true,
      hiveMind: true,
      webThreatFeeds: true,
      botHosts: true,
      evaluations: true,
      gatewayRequestLog: true,
      documentRendering: true,
    },
  }

  export function normalizeFeatures(features: Features): Features {
    const oidcSso = features.oidcSso === true || features.ssoEntra === true
    const siemExport = features.siemExport === true || features.auditExport === true
    return {
      ...features,
      oidcSso,
      ssoEntra: oidcSso,
      siemExport,
      auditExport: siemExport,
    }
  }

  export function featureFlagKeyOf(value: string): FeatureFlagKey | null {
    return FEATURE_CATALOG.find((entry) => entry.key === value)?.key ?? null
  }

  export function featureLabelOf(feature: FeatureFlagKey): string {
    return FEATURE_CATALOG.find((entry) => entry.key === feature)?.label ?? feature
  }

  export function enterpriseNavRouteFor(pathname: string): { href: string; feature: FeatureFlagKey } | null {
    return (
      ENTERPRISE_NAV_ROUTES.find((route) => pathname === route.href || pathname.startsWith(`${route.href}/`)) ?? null
    )
  }

  export function hasFeature(features: Features, feature: FeatureFlagKey): boolean {
    const normalized = normalizeFeatures(features)
    return normalized[feature] === true
  }

  export type TierLockedFeatureKey = FeatureFlagKey | "ssoEntra"

  const ENTERPRISE_FEATURE_ALIASES: ReadonlyArray<TierLockedFeatureKey> = ["ssoEntra", "auditExport"]

  export const ENTERPRISE_TIER_LOCKED_FEATURES: ReadonlyArray<TierLockedFeatureKey> = Array.from(
    new Set<TierLockedFeatureKey>([
      ...FEATURE_CATALOG.filter((entry) => entry.minTier === "enterprise").map((entry) => entry.key),
      ...ENTERPRISE_FEATURE_ALIASES,
    ]),
  )

  function withoutTierLockedFeatures(tier: Tier, features: Features): Features {
    if (tier === "enterprise") return features
    const locked = Object.fromEntries(ENTERPRISE_TIER_LOCKED_FEATURES.map((key) => [key, false]))
    return { ...features, ...locked }
  }

  export function featuresForTier(tier: Tier, overrides?: Features | null): Features {
    const base = DEFAULT_FEATURES[tier]
    if (!overrides) return { ...base }
    return withoutTierLockedFeatures(tier, normalizeFeatures({ ...base, ...overrides }))
  }
}
