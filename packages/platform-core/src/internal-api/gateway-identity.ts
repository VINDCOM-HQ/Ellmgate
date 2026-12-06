import z from "zod"
import { HouseTimestamp } from "../schemas/house-timestamp"
import { License } from "../schemas/license"
import { IntegrationAccessKey } from "../schemas/integration-access-key"
import { InternalRoute } from "./route"

export namespace GatewayIdentityApi {
  export const SUBJECT_IDENTITY_UNRESOLVED = "subject_identity_unresolved"
  const SUBJECT_PATTERN = /^[^\s\u0000-\u001f\u007f]+$/
  const tokenHash = z.string().length(64)

  export const SignedEntitlementToken = z.strictObject({
    payload: z.string().min(1).max(8192),
    signature: z.string().min(1).max(512),
    kid: z.string().min(1).max(128),
  })

  export const LicenseStatus = z.strictObject({
    status: License.StatusSchema,
    enforced: z.boolean(),
    licensed: z.boolean(),
    tier: License.TierSchema,
    expiresAt: HouseTimestamp.Schema.nullable(),
    entitlementToken: SignedEntitlementToken.nullable(),
    auditTrail: z.boolean().nullable(),
  })
  export type LicenseStatus = z.infer<typeof LicenseStatus>
  export const LicenseStatusResponse = z.strictObject({ data: LicenseStatus })

  export const HiveMindEntitlement = LicenseStatus.omit({ enforced: true, auditTrail: true })
  export type HiveMindEntitlement = z.infer<typeof HiveMindEntitlement>
  export const HiveMindEntitlementResponse = z.strictObject({ data: HiveMindEntitlement })

  export const ValidateKeyRequest = IntegrationAccessKey.ValidateRequest
  export const ValidateKeyResponse = z.strictObject({ data: IntegrationAccessKey.ValidateResponse })

  export const RotationDueRequest = z.strictObject({ tokenHash })
  export const RotationDueResponse = z.strictObject({
    data: z.strictObject({ due: z.boolean(), dueAt: z.string().datetime().nullable() }),
  })

  export const SelfRotateRequest = IntegrationAccessKey.Rotate.extend({
    tokenHash,
  }).strict()
  export const SelfRotateResponse = z.strictObject({ data: z.strictObject({ plaintextToken: z.string().min(1) }) })

  export const DeploymentResponse = z.strictObject({ data: z.strictObject({ tenantId: z.string().uuid() }) })

  export const UserStatusResponse = z.strictObject({
    data: z.strictObject({ enabled: z.boolean(), tenantEnabled: z.boolean(), suspended: z.boolean() }),
  })

  export const PrincipalResolveRequest = z.strictObject({
    issuer: z.string().min(1).max(2048),
    tenantDirectoryId: z.string().uuid(),
    subject: z.string().min(1).max(512).regex(SUBJECT_PATTERN),
    email: z.string().max(320).optional(),
    displayName: z.string().max(255).optional(),
    groups: z.array(z.string().max(512)).max(2048).default([]),
  })
  export const PrincipalResolveResponse = z.strictObject({
    data: z.strictObject({
      tenantId: z.string().uuid(),
      userId: z.string().uuid(),
      enabled: z.boolean(),
    }),
  })

  export const SubjectIdentityRequest = z.strictObject({ externalSubjectId: z.string().min(1).max(512) })
  export const SubjectIdentityResponse = z.strictObject({
    data: z.strictObject({
      subjectId: z.string().uuid(),
      matchedOn: z.enum(["user_id", "idp_user_id", "entra_object_id"]),
      enabled: z.boolean(),
    }),
  })

  const gateway = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `gateway.${id}`, caller: "gateway", callee: "console", ...rest })

  export const routes = [
    gateway("integrationKeys.validate", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-keys/validations",
      request: ValidateKeyRequest,
      response: ValidateKeyResponse,
      responseKind: "json",
    }),
    gateway("integrationKeyRotationChecks.create", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-key-rotation-checks",
      request: RotationDueRequest,
      response: RotationDueResponse,
      responseKind: "json",
    }),
    gateway("integrationKeyRotations.create", {
      method: "POST",
      path: "/internal/v1/gateway/integration-access-key-rotations",
      request: SelfRotateRequest,
      response: SelfRotateResponse,
      responseKind: "json",
      status: 201,
      idempotencyKey: true,
    }),
    gateway("license", {
      method: "GET",
      path: "/internal/v1/gateway/license",
      response: LicenseStatusResponse,
      responseKind: "json",
    }),
    gateway("deployment", {
      method: "GET",
      path: "/internal/v1/gateway/deployment",
      response: DeploymentResponse,
      responseKind: "json",
    }),
    gateway("users.status", {
      method: "GET",
      path: "/internal/v1/gateway/users/{userId}/status",
      response: UserStatusResponse,
      responseKind: "json",
    }),
    gateway("principals.resolve", {
      method: "POST",
      path: "/internal/v1/gateway/principals/resolutions",
      request: PrincipalResolveRequest,
      response: PrincipalResolveResponse,
      responseKind: "json",
    }),
    gateway("subjectIdentity.resolve", {
      method: "POST",
      path: "/internal/v1/gateway/subject-identity/resolutions",
      request: SubjectIdentityRequest,
      response: SubjectIdentityResponse,
      responseKind: "json",
      refusals: [SUBJECT_IDENTITY_UNRESOLVED],
    }),
    InternalRoute.define({
      id: "hivemind.entitlement",
      caller: "hivemind",
      callee: "console",
      method: "GET",
      path: "/internal/v1/hivemind/entitlement",
      response: HiveMindEntitlementResponse,
      responseKind: "json",
    }),
  ] as const
}
