import { z } from "zod"
import { parseErrorResponse } from "@vindcom/platform-core/http/error-body"
import {
  PRIVILEGED_ROLE_PERMISSIONS,
  REVIEWED_ACCESS_ROLE_PERMISSIONS,
} from "@vindcom/platform-core/security/role-matching"
import { roleUsesDepartmentScope } from "./department-scope"
import { IDENTITY_PROVIDER_NOT_CONFIGURED_NOTE, type IdentityProviderGroupsAccess } from "./identity-provider-groups"
export { roleUsesDepartmentScope }
export type { IdentityProviderGroupsAccess }

export const CONSOLE_OWNER_GROUP_ID = "local_admin_group"
export const CONSOLE_OWNER_GROUP_LABEL = "Console owner account (built in)"

export const ROLE_APPLICABILITIES = ["tenant_default", "explicit_subjects", "explicit_groups"] as const
export type RoleApplicability = (typeof ROLE_APPLICABILITIES)[number]

export const EFFORT_LEVELS = ["off", "low", "medium", "high", "max"] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]
export type DefaultEffort = "auto" | EffortLevel

const EffortFormSchema = z.object({
  maxEffort: z.enum(EFFORT_LEVELS),
  defaultEffort: z.enum(["auto", ...EFFORT_LEVELS]),
  allowAuto: z.boolean(),
})

export type RoleEffortForm = z.infer<typeof EffortFormSchema>

export interface RoleRecord {
  readonly id: string
  readonly name: string
  readonly entraGroupIds?: readonly string[] | null
  readonly idpGroupIds?: readonly string[] | null
  readonly permissions?: Readonly<Record<string, unknown>> | null
  readonly applicability?: string | null
  readonly isSystem: boolean
  readonly assignedUserCount?: number
}

const GroupIds = z.array(z.string()).nullable().optional()

export const RoleRecordSchema: z.ZodType<RoleRecord> = z.object({
  id: z.string(),
  name: z.string(),
  entraGroupIds: GroupIds,
  idpGroupIds: GroupIds,
  permissions: z.record(z.string(), z.unknown()).nullable().optional(),
  applicability: z.string().nullable().optional(),
  isSystem: z.boolean(),
  assignedUserCount: z.number().int().optional(),
})

export interface RoleFormState {
  readonly name: string
  readonly applicability: RoleApplicability
  readonly flags: Readonly<Record<string, boolean>>
  readonly groupIds: readonly string[]
  readonly assignedUserIds: readonly string[]
  readonly effort: RoleEffortForm
  readonly departmentScopeId: string
}

export interface RolePayload {
  name: string
  applicability: RoleApplicability
  permissions: Record<string, boolean>
  effortPolicy: RoleEffortForm
  idpGroupIds: string[]
  assignedUserIds?: string[]
  departmentScopeId: string | null
}

export interface ApplicabilityChoice {
  readonly value: RoleApplicability
  readonly label: string
  readonly description: string
  readonly disabled?: boolean
  readonly note?: string
}

const DEFAULT_EFFORT: RoleEffortForm = { maxEffort: "max", defaultEffort: "auto", allowAuto: true }

const FRIENDLY_ERRORS: Readonly<Record<string, string>> = {
  unknown_applicability: "Choose who this role applies to.",
  explicit_groups_requires_groups: "Add at least one identity provider group, or choose a different option.",
  explicit_subjects_requires_subjects: "Pick at least one user for this role.",
  privileged_tenant_default_forbidden:
    "A role with administrator permissions can't apply to everyone. Pick specific users instead.",
  reviewed_access_tenant_default_forbidden:
    "A role that can see usage, logs, dashboards, the audit trail or the fleet can't apply to everyone. Pick specific users instead.",
  seeded_admin_tenant_default_forbidden:
    "The Global Administrator role can't apply to everyone. Pick specific users instead.",
  cross_tenant_group_reference: "One of the groups isn't part of this organisation.",
  cross_tenant_subject_reference: "One of the selected users isn't part of this organisation.",
  admin_role_requires_assignment:
    "The Global Administrator role must keep at least one user, or nobody could manage the console.",
  admin_role_change_forbidden:
    "Only a Global Administrator can create, change, assign or remove roles that carry console permissions.",
  system_role_read_only: "Built-in roles keep their name and permissions. You can still change who holds them.",
  built_in_role_membership_forbidden: "Only a Global Administrator can change who a built-in role applies to.",
  console_access_last_holder:
    "This change would leave nobody able to sign in to the management console. Give another active user a role with console access first.",
  global_administrator_last_holder:
    "This change would leave nobody able to manage administrator roles. Give another active user the Global Administrator role first.",
  assigned_users_invalid: "One or more selected users can't be given this role. Refresh the page and try again.",
  assigned_users_require_explicit_subjects: "Users can only be picked when the role applies to specific users.",
  role_name_taken: "Another role already uses that name.",
}

const SAVE_FALLBACK = "The role could not be saved. Try again."

function isApplicability(value: unknown): value is RoleApplicability {
  return typeof value === "string" && (ROLE_APPLICABILITIES as readonly string[]).includes(value)
}

function trueFlags(permissions: Readonly<Record<string, unknown>>): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(permissions)
      .filter(([, value]) => value === true)
      .map(([key]) => [key, true]),
  )
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

export function emptyRoleForm(): RoleFormState {
  return {
    name: "",
    applicability: "explicit_subjects",
    flags: {},
    groupIds: [],
    assignedUserIds: [],
    effort: { ...DEFAULT_EFFORT },
    departmentScopeId: "",
  }
}

export function roleGroupIdsOf(role: RoleRecord): string[] {
  const idp = role.idpGroupIds ?? []
  return [...(idp.length > 0 ? idp : (role.entraGroupIds ?? []))]
}

export function storedApplicability(role: RoleRecord): RoleApplicability {
  return isApplicability(role.applicability) ? role.applicability : "explicit_groups"
}

export function holdsConsoleOwnerGroup(groupIds: readonly string[]): boolean {
  return groupIds.includes(CONSOLE_OWNER_GROUP_ID)
}

function isConsoleOwnerMapping(role: RoleRecord): boolean {
  return storedApplicability(role) === "explicit_groups" && holdsConsoleOwnerGroup(roleGroupIdsOf(role))
}

function editableApplicability(role: RoleRecord, groups: IdentityProviderGroupsAccess): RoleApplicability {
  const stored = storedApplicability(role)
  if (stored !== "explicit_groups" || groups !== "unavailable" || isConsoleOwnerMapping(role)) return stored
  return "explicit_subjects"
}

export function roleToForm(
  role: RoleRecord,
  assignedUserIds: readonly string[],
  groups: IdentityProviderGroupsAccess,
): RoleFormState {
  const permissions = role.permissions ?? {}
  const effort = EffortFormSchema.safeParse(permissions.effortPolicy)
  return {
    name: role.name,
    applicability: editableApplicability(role, groups),
    flags: trueFlags(permissions),
    groupIds: roleGroupIdsOf(role),
    assignedUserIds: [...assignedUserIds],
    effort: effort.success ? effort.data : { ...DEFAULT_EFFORT },
    departmentScopeId: typeof permissions.department_scope_id === "string" ? permissions.department_scope_id : "",
  }
}

export function withFlag(form: RoleFormState, key: string, enabled: boolean): RoleFormState {
  const remaining = Object.fromEntries(Object.entries(form.flags).filter(([flag]) => flag !== key))
  return { ...form, flags: enabled ? { ...remaining, [key]: true } : remaining }
}

export function formToPayload(form: RoleFormState): RolePayload {
  const groupIds = unique(form.groupIds.map((id) => id.trim()).filter(Boolean))
  const base: RolePayload = {
    name: form.name.trim(),
    applicability: form.applicability,
    permissions: trueFlags(form.flags),
    effortPolicy: { ...form.effort },
    idpGroupIds: groupIds,
    departmentScopeId: roleUsesDepartmentScope(form.flags) ? form.departmentScopeId || null : null,
  }
  return form.applicability === "explicit_subjects" ? { ...base, assignedUserIds: unique(form.assignedUserIds) } : base
}

export function roleFormIssue(form: RoleFormState): string | null {
  if (form.name.trim().length === 0) return "Give the role a name."
  if (form.applicability === "explicit_subjects" && form.assignedUserIds.length === 0) {
    return friendlyRoleError("explicit_subjects_requires_subjects")
  }
  if (form.applicability === "explicit_groups" && form.groupIds.every((id) => id.trim().length === 0)) {
    return friendlyRoleError("explicit_groups_requires_groups")
  }
  if (form.applicability === "tenant_default") {
    if (PRIVILEGED_ROLE_PERMISSIONS.some((flag) => form.flags[flag] === true)) {
      return friendlyRoleError("privileged_tenant_default_forbidden")
    }
    if (REVIEWED_ACCESS_ROLE_PERMISSIONS.some((flag) => form.flags[flag] === true)) {
      return friendlyRoleError("reviewed_access_tenant_default_forbidden")
    }
  }
  return null
}

export function friendlyRoleError(message: string | undefined | null): string {
  if (!message || message.trim().length === 0) return SAVE_FALLBACK
  return FRIENDLY_ERRORS[message] ?? message
}

export async function roleRefusalMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  const refusal = parseErrorResponse(body)?.error
  if (!refusal) return SAVE_FALLBACK
  return FRIENDLY_ERRORS[refusal.code] ?? friendlyRoleError(refusal.message)
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

export function appliesToSummary(role: RoleRecord, groups: IdentityProviderGroupsAccess): string {
  if (role.applicability === "tenant_default") return "Everyone"
  if (role.applicability === "explicit_subjects") {
    const count = role.assignedUserCount ?? 0
    return count > 0 ? plural(count, "user") : "Nobody yet"
  }
  if (groups === "unavailable") return isConsoleOwnerMapping(role) ? "Console owner" : "Nobody yet"
  const groupCount = roleGroupIdsOf(role).length
  return groupCount > 0 ? plural(groupCount, "IdP group") : "Nobody yet"
}

const CHOICES: Readonly<Record<RoleApplicability, ApplicabilityChoice>> = {
  tenant_default: {
    value: "tenant_default",
    label: "Everyone in the organisation",
    description: "Every person who signs in gets this role. Not allowed for administrator or reviewer permissions.",
  },
  explicit_subjects: {
    value: "explicit_subjects",
    label: "Specific users",
    description: "Only the people you pick below get this role.",
  },
  explicit_groups: {
    value: "explicit_groups",
    label: "Identity provider groups",
    description: "People in any of these groups at your identity provider get this role.",
  },
}

const CONSOLE_OWNER_CHOICE: ApplicabilityChoice = {
  value: "explicit_groups",
  label: CONSOLE_OWNER_GROUP_LABEL,
  description: "The console owner holds this role. Choose Specific users to give it to named people instead.",
}

function groupChoice(groups: IdentityProviderGroupsAccess, storedRole: RoleRecord | null): ApplicabilityChoice | null {
  if (groups === "available") return CHOICES.explicit_groups
  const storedGroups = storedRole !== null && storedApplicability(storedRole) === "explicit_groups"
  if (groups === "unconfigured") {
    return storedGroups
      ? CHOICES.explicit_groups
      : { ...CHOICES.explicit_groups, disabled: true, note: IDENTITY_PROVIDER_NOT_CONFIGURED_NOTE }
  }
  return storedRole !== null && isConsoleOwnerMapping(storedRole) ? CONSOLE_OWNER_CHOICE : null
}

export function applicabilityChoices(
  groups: IdentityProviderGroupsAccess,
  storedRole: RoleRecord | null,
): ApplicabilityChoice[] {
  const extra = groupChoice(groups, storedRole)
  return [CHOICES.tenant_default, CHOICES.explicit_subjects, ...(extra ? [extra] : [])]
}

export function parseGroupIds(text: string): string[] {
  return unique(
    text
      .split(/[\n,]/)
      .map((id) => id.trim())
      .filter(Boolean),
  )
}
