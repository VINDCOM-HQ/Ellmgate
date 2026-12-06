import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"

export namespace EnrollmentToken {
  export const LINK_TTL_MINUTES = EnrollmentProtocol.LINK_TOKEN_TTL_SECONDS / 60
  export const BULK_MAX_EXPIRY_HOURS = EnrollmentProtocol.BULK_TOKEN_MAX_TTL_SECONDS / 3600
  export const MAX_BULK_ACTIVATIONS = 100_000
  export const MAX_HOURLY_CAP = 10_000
  export const MAX_BULK_REVOKE = 500

  export const TokenClass = z.enum(["link", "bulk", "bot_replica"])
  export type TokenClass = z.infer<typeof TokenClass>

  export const MakRequirement = z.enum(["optional", "required"])
  export type MakRequirement = z.infer<typeof MakRequirement>

  export const MakProtection = z.enum(["tpm", "software"])
  export type MakProtection = z.infer<typeof MakProtection>

  export const ActivationScope = z.enum(["machine", "user", "bot_replica"])
  export type ActivationScope = z.infer<typeof ActivationScope>

  export const MAX_USER_KEY_CAP = 1000

  export const Status = z.enum(["active", "expired", "revoked", "exhausted"])
  export type Status = z.infer<typeof Status>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      tokenClass: TokenClass,
      label: z.string().min(1).max(255),
      maxActivations: z.number().int().min(0),
      activationCount: z.number().int().min(0),
      deviceCount: z.number().int().min(0),
      hourlyCap: z.number().int().min(1).nullable(),
      expiresAt: z.string().datetime().nullable(),
      revoked: z.boolean(),
      makRequirement: MakRequirement,
      usageAlertedAt: z.string().datetime().nullable(),
      createdBy: z.string().uuid(),
      createdByEmail: z.string().max(320).nullable(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "EnrollmentToken" })
  export type Info = z.infer<typeof Info>

  export const DeleteRefusal = z.enum(["enrollment_token_active", "enrollment_token_has_devices"])
  export type DeleteRefusal = z.infer<typeof DeleteRefusal>

  const Label = z.string().trim().min(1).max(255)

  export const CreateLink = z.strictObject({ tokenClass: z.literal("link"), label: Label })

  export const CreateBulk = z.strictObject({
    tokenClass: z.literal("bulk"),
    label: Label,
    maxActivations: z.number().int().min(1).max(MAX_BULK_ACTIVATIONS),
    expiresInHours: z.number().int().min(1).max(BULK_MAX_EXPIRY_HOURS),
    hourlyCap: z.number().int().min(1).max(MAX_HOURLY_CAP),
    makRequirement: MakRequirement.optional(),
  })

  export const Create = z
    .discriminatedUnion("tokenClass", [CreateLink, CreateBulk])
    .meta({ ref: "EnrollmentTokenCreate" })
  export type Create = z.infer<typeof Create>

  export const Created = Info.extend({ token: z.string(), enrollmentLink: z.string() }).meta({
    ref: "EnrollmentTokenCreated",
  })
  export type Created = z.infer<typeof Created>

  export const ActivationStatus = z.enum(["active", "revoked", "unenrolled"])
  export type ActivationStatus = z.infer<typeof ActivationStatus>

  export const DeploymentIdentity = z
    .strictObject({
      deploymentId: z.string().uuid(),
      consoleUrl: z.string().nullable(),
      signingKey: ConfigSignature.PublicKey,
      pinnedKey: z.string().regex(/^k1_[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{43}$/),
      deploymentFingerprint: z.string().regex(/^[0-9a-f]{32}$/),
    })
    .meta({ ref: "EnrollmentDeploymentIdentity" })
  export type DeploymentIdentity = z.infer<typeof DeploymentIdentity>

  export const Activation = z
    .object({
      id: z.string().uuid(),
      tokenId: z.string().uuid(),
      tokenLabel: z.string().nullable(),
      status: ActivationStatus,
      deviceKeyThumbprint: z.string(),
      reportedHostname: z.string().nullable(),
      reportedPlatform: z.string().nullable(),
      reportedArch: z.string().nullable(),
      reportedAgentVersion: z.string().nullable(),
      createdAt: z.string().datetime(),
      lastHeartbeatAt: z.string().datetime().nullable(),
      revokedAt: z.string().datetime().nullable(),
      unenrolledAt: z.string().datetime().nullable(),
      makProtection: MakProtection.nullable(),
      makRegisteredAt: z.string().datetime().nullable(),
      scope: ActivationScope.nullable(),
      userKeyCount: z.number().int().min(0),
      userKeyCap: z.number().int().min(1).max(MAX_USER_KEY_CAP),
      userKeyCapOverride: z.number().int().min(1).max(MAX_USER_KEY_CAP).nullable(),
      possibleClone: z.boolean(),
    })
    .meta({ ref: "EnrollmentActivation" })
  export type Activation = z.infer<typeof Activation>

  export const MAX_PAGE_SIZE = 500

  export const ATTESTATION_STATES = [
    "attested_tpm",
    "attested_software",
    "attestable",
    "non_windows",
    "user_enrolled",
  ] as const
  export const AttestationState = z.enum(ATTESTATION_STATES)
  export type AttestationState = z.infer<typeof AttestationState>

  export const PageCursor = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/)
  export type PageCursor = z.infer<typeof PageCursor>

  export const ActivationQuery = z.strictObject({
    tokenId: z.string().uuid().optional(),
    status: ActivationStatus.optional(),
    attestation: AttestationState.optional(),
    cursor: PageCursor.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(200),
  })
  export type ActivationQuery = z.infer<typeof ActivationQuery>

  export const RevokeSelection = z
    .discriminatedUnion("scope", [
      z.strictObject({
        scope: z.literal("selected"),
        activationIds: z
          .array(z.string().uuid())
          .min(1)
          .max(MAX_BULK_REVOKE)
          .refine((ids) => new Set(ids).size === ids.length, { message: "Activation ids must be unique" }),
      }),
      z.strictObject({ scope: z.literal("token"), tokenId: z.string().uuid() }),
      z.strictObject({ scope: z.literal("all"), password: z.string().min(1).max(512).optional() }),
    ])
    .meta({ ref: "EnrollmentRevokeSelection" })
  export type RevokeSelection = z.infer<typeof RevokeSelection>
}
