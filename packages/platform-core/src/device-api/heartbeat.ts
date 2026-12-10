import z from "zod"
import { LicenseStanding } from "@vindcom/platform-core/schemas/license-standing"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"

export namespace DeviceHeartbeat {
  export const PATH = "/api/v1/device/heartbeats"
  export const MAX_HOSTNAME_LENGTH = 255
  export const MAX_VERSION_LENGTH = 64
  export const MAX_COUNTER = Number.MAX_SAFE_INTEGER

  const Counter = z.number().int().min(0).max(MAX_COUNTER)
  const Version = z
    .string()
    .min(1)
    .max(MAX_VERSION_LENGTH)
    .regex(/^[A-Za-z0-9._+-]+$/)
  const Instant = z.string().datetime()

  export const AgentType = z.enum(["tui", "desktop", "vscode", "webui"])
  export type AgentType = z.infer<typeof AgentType>

  export const ConfigStatus = z.enum(["config_format_unsupported", "engine_update_required"])
  export type ConfigStatus = z.infer<typeof ConfigStatus>

  export const DeviceId = z.string().uuid()
  export const DeviceSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

  export const PresentedDevice = z.strictObject({
    id: DeviceId,
    secret: DeviceSecret,
  })
  export type PresentedDevice = z.infer<typeof PresentedDevice>

  export const Request = z.strictObject({
    hostname: z.string().min(1).max(MAX_HOSTNAME_LENGTH),
    machineUpn: z.string().min(1).max(MAX_HOSTNAME_LENGTH).optional(),
    agentType: AgentType,
    agentVersion: Version,
    engineVersion: Version.optional(),
    configStatus: ConfigStatus.optional(),
    configContract: z.number().int().min(0).max(10_000).optional(),
    sessionCount: Counter,
    uptimeSeconds: Counter,
    device: PresentedDevice.optional(),
    execution: ElevatedExecution.Reported.optional(),
  })
  export type Request = z.infer<typeof Request>

  export const IssuedDevice = z.strictObject({
    id: z.string().min(1).max(128),
    secret: z.string().min(1).max(512),
  })
  export type IssuedDevice = z.infer<typeof IssuedDevice>

  export const LicenseWarning = z.enum(["license_enforcement_active", "license_expiring", "grace_period_active"])
  export type LicenseWarning = z.infer<typeof LicenseWarning>

  export const LicenseState = z.strictObject({
    tier: LicenseStanding.TierSchema,
    licensed: z.boolean(),
    features: z.record(z.string(), z.boolean()),
    expiresAt: Instant.nullable(),
    status: LicenseStanding.StatusSchema,
    warnings: z.array(LicenseWarning),
    gracePeriodUntil: Instant.nullable(),
    enforced: z.boolean(),
  })
  export type LicenseState = z.infer<typeof LicenseState>

  export const UsageLimit = z.strictObject({
    name: z.string().min(1).max(255).optional(),
    limitType: TokenLimit.LimitType,
    period: TokenLimit.Period,
    maxTokens: z.number().int().positive().optional(),
    maxCostMicroCents: z.number().int().positive().optional(),
    currentTokens: Counter,
    currentCostMicroCents: Counter,
    periodStartsAt: Instant,
    periodEndsAt: Instant.optional(),
  })
  export type UsageLimit = z.infer<typeof UsageLimit>

  export const BlockedReason = z.enum([
    "account_suspended",
    "registration_revoked",
    "license_not_activated",
    "quota_exceeded",
  ])
  export type BlockedReason = z.infer<typeof BlockedReason>

  export const Response = z.strictObject({
    device: IssuedDevice.optional(),
    configVersion: z.string().min(1),
    serverTime: Instant,
    usageLimits: z.array(UsageLimit),
    blocked: z.boolean(),
    blockedReason: BlockedReason.nullable(),
    blockedUntil: Instant.nullable(),
    license: LicenseState,
  })
  export type Response = z.infer<typeof Response>

  export const ResponseBody = z.strictObject({ data: Response })
  export type ResponseBody = z.infer<typeof ResponseBody>
}
