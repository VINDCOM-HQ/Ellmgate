import { z } from "zod"
import { EffortPolicy } from "@vindcom/platform-core/schemas/effort-policy"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import type { RolePermissions } from "#schema"
import { ApiError, validationError } from "./api-utils"
import { friendlyRoleError } from "#lib/role-form.ts"
import { MAX_ROLE_ASSIGNEES } from "./role-subject-assignment-admin"
import { getDepartmentById } from "./department-utils"
import { DEPARTMENT_SCOPE_KEY, carriesDepartmentScope, roleUsesDepartmentScope } from "#lib/department-scope.ts"

const EFFORT_POLICY_KEY = "effortPolicy"
export const ADVISOR_POLICY_KEY = "advisorPolicy"
const RESERVED_PERMISSION_KEYS = [EFFORT_POLICY_KEY, DEPARTMENT_SCOPE_KEY, ADVISOR_POLICY_KEY] as const

export const RoleFlagsSchema = z
  .record(z.string().min(1).max(64), z.boolean())
  .refine((flags) => RESERVED_PERMISSION_KEYS.every((key) => !Object.hasOwn(flags, key)), {
    message: "effortPolicy, department_scope_id and advisorPolicy are not permission flags; send them as top-level fields",
  })

export const AssignedUserIdsSchema = z
  .array(z.string().uuid())
  .max(MAX_ROLE_ASSIGNEES)
  .refine((ids) => new Set(ids).size === ids.length, { message: "user IDs must be unique" })

export const RoleApplicabilitySchema = z.enum(["explicit_groups", "explicit_subjects", "tenant_default"])

export const roleWriteFields = {
  name: z.string().trim().min(1).max(255),
  entraGroupIds: z.array(z.string().uuid()).max(200),
  idpGroupIds: z.array(z.string().trim().min(1).max(512)).max(200),
  permissions: RoleFlagsSchema,
  effortPolicy: EffortPolicy.Managed.nullable(),
  departmentScopeId: z.string().uuid().nullable(),
  advisorPolicy: AdvisorConfig.RoleOverride.strict().nullable(),
  applicability: RoleApplicabilitySchema,
  assignedUserIds: AssignedUserIdsSchema,
}

export type RoleApplicability = z.infer<typeof RoleApplicabilitySchema>

export function roleFlags(permissions: Readonly<Record<string, unknown>> | null | undefined): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(permissions ?? {}).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
  )
}

export function storedEffortPolicy(
  permissions: Readonly<Record<string, unknown>> | null | undefined,
): EffortPolicy.Managed | null {
  const parsed = EffortPolicy.Managed.safeParse((permissions ?? {})[EFFORT_POLICY_KEY])
  return parsed.success ? parsed.data : null
}

export function storedDepartmentScopeId(permissions: Readonly<Record<string, unknown>> | null | undefined): string | null {
  const parsed = roleWriteFields.departmentScopeId.safeParse((permissions ?? {})[DEPARTMENT_SCOPE_KEY])
  return parsed.success ? parsed.data : null
}

export function storedAdvisorPolicy(
  permissions: Readonly<Record<string, unknown>> | null | undefined,
): AdvisorConfig.RoleOverride | null {
  const parsed = roleWriteFields.advisorPolicy.safeParse((permissions ?? {})[ADVISOR_POLICY_KEY])
  return parsed.success ? parsed.data : null
}

export type RolePermissionSettings = {
  readonly effortPolicy?: EffortPolicy.Managed | null
  readonly departmentScopeId?: string | null
  readonly advisorPolicy?: AdvisorConfig.RoleOverride | null
}

export function composeRolePermissions(
  flags: Readonly<Record<string, boolean>>,
  settings: RolePermissionSettings,
): RolePermissions {
  return {
    ...roleFlags(flags),
    ...(settings.effortPolicy ? { [EFFORT_POLICY_KEY]: settings.effortPolicy } : {}),
    ...(settings.departmentScopeId ? { [DEPARTMENT_SCOPE_KEY]: settings.departmentScopeId } : {}),
    ...(settings.advisorPolicy ? { [ADVISOR_POLICY_KEY]: settings.advisorPolicy } : {}),
  }
}

export type RolePermissionUpdate = RolePermissionSettings & {
  readonly permissions?: Record<string, boolean>
}

export function updatedRolePermissions(
  update: RolePermissionUpdate,
  current: Readonly<Record<string, unknown>> | null | undefined,
): RolePermissions | undefined {
  const fields = [update.permissions, update.effortPolicy, update.departmentScopeId, update.advisorPolicy]
  if (fields.every((field) => field === undefined)) return undefined
  return composeRolePermissions(update.permissions ?? roleFlags(current), {
    effortPolicy: update.effortPolicy === undefined ? storedEffortPolicy(current) : update.effortPolicy,
    departmentScopeId:
      update.departmentScopeId === undefined ? storedDepartmentScopeId(current) : update.departmentScopeId,
    advisorPolicy: update.advisorPolicy === undefined ? storedAdvisorPolicy(current) : update.advisorPolicy,
  })
}

export function assertScopeFitsFlags(permissions: Readonly<Record<string, unknown>> | null | undefined): void {
  if (carriesDepartmentScope(permissions) && !roleUsesDepartmentScope(permissions)) {
    throw validationError(
      "departmentScopeId",
      "A department usage scope only applies to a role with View department usage or Export chargeback.",
    )
  }
}

export async function assertDepartmentScopeInTenant(tenantId: string, departmentScopeId: string | null | undefined) {
  if (!departmentScopeId) return
  const department = await getDepartmentById(tenantId, departmentScopeId)
  if (!department || department.status !== "active") {
    throw validationError("departmentScopeId", "Pick a current department for the role's usage scope.")
  }
}

export function assertAssigneesMatchApplicability(
  applicability: RoleApplicability,
  assignedUserIds: readonly string[] | undefined,
): void {
  if (assignedUserIds !== undefined && applicability !== "explicit_subjects") {
    throw validationError("applicability", friendlyRoleError("assigned_users_require_explicit_subjects"))
  }
}

const PG_UNIQUE_VIOLATION = "23505"

export function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null
  return candidate?.code === PG_UNIQUE_VIOLATION || candidate?.cause?.code === PG_UNIQUE_VIOLATION
}
