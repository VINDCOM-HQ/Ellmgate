import z from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { Page } from "@vindcom/platform-core/http/page"

export namespace EnrollmentUserKeyAdmin {
  export const MIN_DORMANT_DAYS = 7
  export const MAX_DORMANT_DAYS = 365
  export const MIN_ATTESTATION_HOURS = 1
  export const MAX_ATTESTATION_HOURS = 168
  export const READINESS_WINDOW_DAYS = 7
  export const GATEWAY_FEED_STATES = ["confirmed", "stale", "never", "unknown"] as const
  export const ENTERPRISE_WEBUI_STATES = ["not_configured", "exempt", "missing"] as const
  export const ENROLLED_DEVICE_MODES = ["off", "report", "enforce"] as const
  export const WOULD_REFUSE_REASONS = ["no_proof", "asserted", "attestation_stale", "no_mak", "machine_proof"] as const

  export const EnrolledDeviceMode = z.enum(ENROLLED_DEVICE_MODES)
  export type EnrolledDeviceMode = z.infer<typeof EnrolledDeviceMode>

  export function enforces(mode: EnrolledDeviceMode): boolean {
    return mode === "enforce"
  }

  export const BINDINGS = ["machine_attested", "asserted"] as const
  export const STATUSES = ["active", "superseded", "revoked", "expired", "relinquished"] as const
  export const STATUS_REASONS = [
    "admin",
    "machine_revoked",
    "machine_unenrolled",
    "user_suspended",
    "user_deleted",
    "idp_refused",
    "subject_mismatch",
    "relinquished",
    "dormant",
    "superseded",
    "cap_evicted",
    "mak_replaced",
  ] as const

  export const Binding = z.enum(BINDINGS)
  export type Binding = z.infer<typeof Binding>

  export const Status = z.enum(STATUSES)
  export type Status = z.infer<typeof Status>

  export const StatusReason = z.enum(STATUS_REASONS)
  export type StatusReason = z.infer<typeof StatusReason>

  const Cap = z.number().int().min(1).max(EnrollmentToken.MAX_USER_KEY_CAP)
  const Password = z.string().min(1).max(512)

  export const RevokeKey = z.strictObject({ block: z.boolean().default(true) }).meta({ ref: "EnrollmentRevokeUserKey" })
  export type RevokeKey = z.infer<typeof RevokeKey>

  export const RevokeForUser = z
    .strictObject({ scope: z.literal("user"), userId: z.string().uuid() })
    .meta({ ref: "EnrollmentRevokeUserKeysForUser" })
  export type RevokeForUser = z.infer<typeof RevokeForUser>

  export const CapOverride = z.strictObject({ cap: Cap.nullable() }).meta({ ref: "EnrollmentUserKeyCapOverride" })
  export type CapOverride = z.infer<typeof CapOverride>

  export const Settings = z
    .strictObject({
      requireEnrolledDeviceMode: EnrolledDeviceMode,
      exemptBrowserClients: z
        .array(z.strictObject({ issuer: z.enum(["local", "enterprise"]), clientId: z.string().min(1).max(256) }))
        .max(16),
      enterpriseWebui: z.enum(ENTERPRISE_WEBUI_STATES),
      userKeyCapDefault: Cap,
      userKeyDormantDays: z.number().int().min(MIN_DORMANT_DAYS).max(MAX_DORMANT_DAYS),
      attestationMaxAgeHours: z.number().int().min(MIN_ATTESTATION_HOURS).max(MAX_ATTESTATION_HOURS),
    })
    .meta({ ref: "EnrollmentUserKeySettings" })
  export type Settings = z.infer<typeof Settings>

  export const SettingsUpdate = z
    .strictObject({
      requireEnrolledDeviceMode: EnrolledDeviceMode.optional(),
      userKeyCapDefault: Cap.optional(),
      userKeyDormantDays: z.number().int().min(MIN_DORMANT_DAYS).max(MAX_DORMANT_DAYS).optional(),
      attestationMaxAgeHours: z.number().int().min(MIN_ATTESTATION_HOURS).max(MAX_ATTESTATION_HOURS).optional(),
      password: Password.optional(),
    })
    .refine(
      (value) =>
        value.requireEnrolledDeviceMode !== undefined ||
        value.userKeyCapDefault !== undefined ||
        value.userKeyDormantDays !== undefined ||
        value.attestationMaxAgeHours !== undefined,
      { message: "Name at least one setting to change" },
    )
    .meta({ ref: "EnrollmentUserKeySettingsUpdate" })
  export type SettingsUpdate = z.infer<typeof SettingsUpdate>

  const Timestamp = z.string().datetime()

  export const UserKeyView = z
    .strictObject({
      id: z.string().uuid(),
      activationId: z.string().uuid(),
      userId: z.string().uuid().nullable(),
      userEmail: z.string().max(320).nullable(),
      userDisplayName: z.string().max(255).nullable(),
      binding: Binding,
      status: Status,
      statusReason: StatusReason.nullable(),
      keyThumbprint: z.string().length(43),
      attestedAt: Timestamp.nullable(),
      lastSeenAt: Timestamp.nullable(),
      createdAt: Timestamp,
      closedAt: Timestamp.nullable(),
      platform: z.string().max(16).nullable(),
      agentVersion: z.string().max(64).nullable(),
    })
    .meta({ ref: "EnrollmentUserKey" })
  export type UserKeyView = z.infer<typeof UserKeyView>

  export const BlockView = z
    .strictObject({
      activationId: z.string().uuid(),
      userId: z.string().uuid(),
      userEmail: z.string().max(320).nullable(),
      userDisplayName: z.string().max(255).nullable(),
      blockedAt: Timestamp,
      sourceUserKeyId: z.string().uuid().nullable(),
    })
    .meta({ ref: "EnrollmentUserKeyBlock" })
  export type BlockView = z.infer<typeof BlockView>

  export const PAGE_LIMITS = { defaultLimit: 100, maxLimit: 500 } as const

  export const UserKeyQuery = z.strictObject({ status: Status.optional(), ...Page.queryShape(PAGE_LIMITS) })
  export type UserKeyQuery = z.infer<typeof UserKeyQuery>

  export const BlockQuery = z.strictObject(Page.queryShape(PAGE_LIMITS))
  export type BlockQuery = z.infer<typeof BlockQuery>

  export const UserKeyPage = Page.list(UserKeyView)
  export const BlockPage = Page.list(BlockView)

  const Count = z.number().int().min(0)

  export const TIERS = ["attestedFresh", "attestedStale", "asserted", "userEnrollment", "proofLess"] as const
  export const Tier = z.enum(TIERS)
  export type Tier = z.infer<typeof Tier>
  export const REFUSED_TIERS: readonly Tier[] = ["attestedStale", "asserted", "proofLess"]

  export const TierCounts = z.strictObject({
    attestedFresh: Count,
    attestedStale: Count,
    asserted: Count,
    userEnrollment: Count,
    proofLess: Count,
  })
  export type TierCounts = z.infer<typeof TierCounts>

  export const WouldRefuse = z.strictObject({
    windowDays: z.number().int().min(1),
    users: Count,
    reasons: z.strictObject({
      noProof: Count,
      asserted: Count,
      attestationStale: Count,
      noMak: Count,
      machineProof: Count,
    }),
  })
  export type WouldRefuse = z.infer<typeof WouldRefuse>

  export type WouldRefuseReason = (typeof WOULD_REFUSE_REASONS)[number]

  export const WOULD_REFUSE_REASON_KEYS: Readonly<Record<WouldRefuseReason, keyof WouldRefuse["reasons"]>> = {
    no_proof: "noProof",
    asserted: "asserted",
    attestation_stale: "attestationStale",
    no_mak: "noMak",
    machine_proof: "machineProof",
  }

  export const Readiness = z
    .strictObject({
      windowDays: z.number().int().min(1),
      counts: TierCounts,
      refusedUsers: Count,
      deviceSessions: TierCounts,
      wouldRefuse: WouldRefuse,
      gateway: z.strictObject({
        state: z.enum(GATEWAY_FEED_STATES),
        lastPollAt: z.string().datetime().nullable(),
        pollers: z
          .array(
            z.strictObject({
              replica: z.string().min(1).max(64),
              lastPollAt: z.string().datetime(),
              deviceEnforcement: z.boolean(),
              reportMode: z.boolean(),
            }),
          )
          .max(64)
          .nullable(),
      }),
    })
    .meta({ ref: "EnrollmentEnrolledDeviceReadiness" })
  export type Readiness = z.infer<typeof Readiness>
}
