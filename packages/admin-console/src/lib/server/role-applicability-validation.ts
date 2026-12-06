import { roleIsPrivileged, roleIsReviewedAccess, type RoleApplicability } from "./role-matching"

export type RoleApplicabilityValidationInput = {
  applicability?: string | null
  entraGroupIds?: readonly string[] | null
  idpGroupIds?: readonly string[] | null
  assignedSubjectIds?: readonly string[] | null
  permissions?: Readonly<Record<string, unknown>> | null
  isSystem?: boolean | null
  name?: string | null
}

export type RoleApplicabilityValidationResult =
  | { ok: true; applicability: RoleApplicability }
  | { ok: false; reasonCode: RoleApplicabilityValidationReason; message: string }

export type RoleApplicabilityValidationReason =
  | "unknown_applicability"
  | "explicit_groups_requires_groups"
  | "explicit_subjects_requires_subjects"
  | "privileged_tenant_default_forbidden"
  | "reviewed_access_tenant_default_forbidden"
  | "seeded_admin_tenant_default_forbidden"
  | "cross_tenant_group_reference"
  | "cross_tenant_subject_reference"

const SEEDED_ADMIN_ROLE_NAME = "Global Administrator"

function nonEmpty(values: readonly string[] | null | undefined): string[] {
  return (values ?? []).filter((value) => typeof value === "string" && value.trim().length > 0)
}

export function validateRoleApplicability(
  input: RoleApplicabilityValidationInput,
  context?: { tenantGroupIds?: ReadonlySet<string>; tenantSubjectIds?: ReadonlySet<string> },
): RoleApplicabilityValidationResult {
  const raw = input.applicability ?? "explicit_groups"
  const privileged = roleIsPrivileged({ permissions: input.permissions ?? {} })
  const reviewedAccess = roleIsReviewedAccess({ permissions: input.permissions ?? {} })

  if (raw !== "explicit_groups" && raw !== "explicit_subjects" && raw !== "tenant_default") {
    return { ok: false, reasonCode: "unknown_applicability", message: "unknown role applicability" }
  }

  if (raw === "tenant_default") {
    if (input.isSystem === true && input.name === SEEDED_ADMIN_ROLE_NAME) {
      return {
        ok: false,
        reasonCode: "seeded_admin_tenant_default_forbidden",
        message: "the Global Administrator role cannot be tenant-wide",
      }
    }
    if (privileged) {
      return {
        ok: false,
        reasonCode: "privileged_tenant_default_forbidden",
        message: "a privileged role cannot be tenant-wide",
      }
    }
    if (reviewedAccess) {
      return {
        ok: false,
        reasonCode: "reviewed_access_tenant_default_forbidden",
        message: "a role granting reviewed access cannot be tenant-wide",
      }
    }
    return { ok: true, applicability: "tenant_default" }
  }

  if (raw === "explicit_groups") {
    const groups = [...nonEmpty(input.idpGroupIds), ...nonEmpty(input.entraGroupIds)]
    if (groups.length === 0) {
      return {
        ok: false,
        reasonCode: "explicit_groups_requires_groups",
        message: "a group-scoped role requires at least one group mapping",
      }
    }
    if (context?.tenantGroupIds && groups.some((group) => !context.tenantGroupIds!.has(group))) {
      return {
        ok: false,
        reasonCode: "cross_tenant_group_reference",
        message: "group mapping is not available in this tenant",
      }
    }
    return { ok: true, applicability: "explicit_groups" }
  }

  const subjects = nonEmpty(input.assignedSubjectIds)
  if (subjects.length === 0) {
    return {
      ok: false,
      reasonCode: "explicit_subjects_requires_subjects",
      message: "a subject-scoped role requires at least one subject assignment",
    }
  }
  if (context?.tenantSubjectIds && subjects.some((subject) => !context.tenantSubjectIds!.has(subject))) {
    return {
      ok: false,
      reasonCode: "cross_tenant_subject_reference",
      message: "subject is not a member of this tenant",
    }
  }
  return { ok: true, applicability: "explicit_subjects" }
}

export function roleConfigurationIsComplete(input: RoleApplicabilityValidationInput): boolean {
  return validateRoleApplicability(input).ok
}
