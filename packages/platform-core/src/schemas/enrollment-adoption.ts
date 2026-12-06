import z from "zod"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"

export namespace EnrollmentAdoption {
  export const DEFAULT_PAGE_SIZE = 100
  export const MAX_AGENT_VERSIONS = 25
  export const KEY_PLATFORMS = ["windows", "macos", "linux", "unknown"] as const
  export const USER_TIERS = [...EnrollmentUserKeyAdmin.TIERS, "refused"] as const

  const Count = z.number().int().min(0)
  const Limit = z.coerce.number().int().min(1).max(EnrollmentToken.MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)

  export const KeyPlatform = z.enum(KEY_PLATFORMS)
  export type KeyPlatform = z.infer<typeof KeyPlatform>

  export const UserTier = z.enum(USER_TIERS)
  export type UserTier = z.infer<typeof UserTier>

  export const Share = z.strictObject({
    count: Count,
    share: z.number().min(0).max(1),
    percent: z.number().min(0).max(100),
  })
  export type Share = z.infer<typeof Share>

  const shareFields = { count: Count, share: Share.shape.share, percent: Share.shape.percent }

  export const DeviceStates = z.strictObject({
    attestedTpm: Share,
    attestedSoftware: Share,
    attestable: Share,
    nonWindows: Share,
    userEnrolled: Share,
  })
  export type DeviceStates = z.infer<typeof DeviceStates>

  export const DEVICE_STATE_KEYS: Readonly<Record<EnrollmentToken.AttestationState, keyof DeviceStates>> = {
    attested_tpm: "attestedTpm",
    attested_software: "attestedSoftware",
    attestable: "attestable",
    non_windows: "nonWindows",
    user_enrolled: "userEnrolled",
  }

  export const KeyGroup = z.strictObject({
    binding: EnrollmentUserKeyAdmin.Binding,
    platform: KeyPlatform,
    admitted: Count,
    ...shareFields,
  })
  export type KeyGroup = z.infer<typeof KeyGroup>

  export const VersionGroup = z.strictObject({ agentVersion: z.string().max(64), ...shareFields })
  export type VersionGroup = z.infer<typeof VersionGroup>

  export const Report = z
    .strictObject({
      generatedAt: z.string().datetime(),
      windowDays: z.number().int().min(1),
      attestationMaxAgeHours: z
        .number()
        .int()
        .min(EnrollmentUserKeyAdmin.MIN_ATTESTATION_HOURS)
        .max(EnrollmentUserKeyAdmin.MAX_ATTESTATION_HOURS),
      devices: z.strictObject({ total: Count, states: DeviceStates }),
      userKeys: z.strictObject({
        total: Count,
        admitted: Share,
        byBindingPlatform: z.array(KeyGroup).max(EnrollmentUserKeyAdmin.BINDINGS.length * KEY_PLATFORMS.length),
      }),
      proofLess: z.strictObject({
        total: Count,
        byAgentVersion: z.array(VersionGroup).max(MAX_AGENT_VERSIONS),
        otherVersions: Share,
      }),
    })
    .meta({ ref: "EnrollmentAdoptionReport" })
  export type Report = z.infer<typeof Report>

  export const DeviceQuery = z.strictObject({
    state: EnrollmentToken.AttestationState,
    cursor: EnrollmentToken.PageCursor.optional(),
    limit: Limit,
  })
  export type DeviceQuery = z.infer<typeof DeviceQuery>

  export const UserQuery = z.strictObject({
    tier: UserTier,
    cursor: EnrollmentToken.PageCursor.optional(),
    limit: Limit,
  })
  export type UserQuery = z.infer<typeof UserQuery>

  export const DevicePage = z
    .strictObject({
      data: z.array(EnrollmentToken.Activation).max(EnrollmentToken.MAX_PAGE_SIZE),
      nextCursor: EnrollmentToken.PageCursor.nullable(),
    })
    .meta({ ref: "EnrollmentAdoptionDevicePage" })
  export type DevicePage = z.infer<typeof DevicePage>

  export const UserRow = z.strictObject({
    userId: z.string().uuid(),
    email: z.string().max(320).nullable(),
    displayName: z.string().max(255).nullable(),
    deviceSessions: EnrollmentUserKeyAdmin.TierCounts,
  })
  export type UserRow = z.infer<typeof UserRow>

  export const UserPage = z
    .strictObject({
      data: z.array(UserRow).max(EnrollmentToken.MAX_PAGE_SIZE),
      nextCursor: EnrollmentToken.PageCursor.nullable(),
    })
    .meta({ ref: "EnrollmentAdoptionUserPage" })
  export type UserPage = z.infer<typeof UserPage>
}
