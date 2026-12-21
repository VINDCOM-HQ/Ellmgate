import z from "zod"
import { ReservedGroups } from "../security/reserved-groups"

const departmentCode = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Invalid department code")

const costCentre = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Invalid cost centre")

export namespace Department {
  export const IDP_GROUP_ID_MAX_LENGTH = 255

  export const RESERVED_IDP_GROUP_MESSAGE = "This group name is reserved for the console owner and cannot be used in a rule"

  export const IdpGroupId = z
    .string()
    .trim()
    .min(1)
    .max(IDP_GROUP_ID_MAX_LENGTH)
    .refine((group) => !ReservedGroups.isReserved(group), { message: RESERVED_IDP_GROUP_MESSAGE })

  export const Status = z.enum(["active", "archived"])
  export type Status = z.infer<typeof Status>

  export const MembershipSource = z.enum(["manual", "idp_rule", "import", "scim"])
  export type MembershipSource = z.infer<typeof MembershipSource>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(255),
      code: departmentCode,
      costCentre: costCentre,
      glAccount: z.string().max(64).nullable().optional(),
      parentDepartmentId: z.string().uuid().nullable().optional(),
      path: z.string().min(1).max(2048),
      budgetOwnerUserId: z.string().uuid().nullable().optional(),
      externalSource: z.string().max(64).nullable().optional(),
      externalId: z.string().max(255).nullable().optional(),
      status: Status,
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "Department" })

  export type Info = z.infer<typeof Info>

  export const Create = z
    .object({
      name: z.string().min(1).max(255),
      code: departmentCode,
      costCentre: costCentre,
      glAccount: z.string().max(64).nullable().optional(),
      parentDepartmentId: z.string().uuid().nullable().optional(),
      budgetOwnerUserId: z.string().uuid().nullable().optional(),
      externalSource: z.string().max(64).nullable().optional(),
      externalId: z.string().max(255).nullable().optional(),
    })
    .meta({ ref: "DepartmentCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial()
    .extend({
      status: Status.optional(),
    })
    .meta({ ref: "DepartmentUpdate" })

  export type Update = z.infer<typeof Update>

  export const MembershipInfo = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      userId: z.string().uuid(),
      departmentId: z.string().uuid(),
      isPrimary: z.boolean(),
      effectiveFrom: z.string().datetime(),
      effectiveTo: z.string().datetime().nullable().optional(),
      source: MembershipSource,
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "DepartmentMembership" })

  export type MembershipInfo = z.infer<typeof MembershipInfo>

  export const AssignPrimary = z
    .object({
      departmentId: z.string().uuid(),
      effectiveFrom: z.string().datetime().optional(),
      source: MembershipSource.default("manual"),
    })
    .meta({ ref: "DepartmentAssignPrimary" })

  export type AssignPrimary = z.infer<typeof AssignPrimary>

  export const IdpRuleInfo = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      departmentId: z.string().uuid(),
      idpGroupId: z.string().min(1).max(IDP_GROUP_ID_MAX_LENGTH),
      priority: z.number().int().min(0).default(0),
      enabled: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "DepartmentIdpRule" })

  export type IdpRuleInfo = z.infer<typeof IdpRuleInfo>

  export const IdpRuleCreate = z
    .object({
      departmentId: z.string().uuid(),
      idpGroupId: IdpGroupId,
      priority: z.number().int().min(0).default(0),
      enabled: z.boolean().default(true),
    })
    .meta({ ref: "DepartmentIdpRuleCreate" })

  export type IdpRuleCreate = z.infer<typeof IdpRuleCreate>

  export const UsageAdjustmentInfo = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      departmentId: z.string().uuid().nullable().optional(),
      periodStart: z.string(),
      periodEnd: z.string(),
      costMicroCentsDelta: z.number().int(),
      tokenDelta: z.number().int().default(0),
      reason: z.string().min(1).max(500),
      createdByUserId: z.string().uuid(),
      createdAt: z.string().datetime(),
    })
    .meta({ ref: "UsageAdjustment" })

  export type UsageAdjustmentInfo = z.infer<typeof UsageAdjustmentInfo>

  export const UsageAdjustmentCreate = z
    .object({
      departmentId: z.string().uuid().nullable().optional(),
      periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      costMicroCentsDelta: z.number().int(),
      tokenDelta: z.number().int().default(0),
      reason: z.string().min(1).max(500),
    })
    .meta({ ref: "UsageAdjustmentCreate" })

  export type UsageAdjustmentCreate = z.infer<typeof UsageAdjustmentCreate>
}
