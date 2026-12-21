import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { resolveCallerPrincipal, type CallerPrincipal } from "./principal-subject"
import { resolveMatchedRoleIdsForSubject } from "./subject-role-resolution"
import { ApiError, validationError } from "#lib/server/api-utils.ts"
import { actingPerson, type ActingPerson } from "./integration-key-budget-roles"
import type { CallerRoleSets } from "./caller-role-sets"
import { IntegrationAccessKey } from "@vindcom/platform-core/schemas/integration-access-key"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const MAX_GROUPS = 200
const MAX_HEADER_LENGTH = 10_000

export function parseGroupsHeader(header: string | null): string[] {
  if (!header || header.length > MAX_HEADER_LENGTH) return []
  return header
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .slice(0, MAX_GROUPS)
}

export function gatewayPrincipalGroups(principal: CallerPrincipal, groups: readonly string[]): string[] {
  return ReservedGroups.forSubject({ isOwner: principal.isOwner, externalGroups: groups })
}

export async function gatewaySubjectGroups(
  tenantId: string,
  principalId: string | null | undefined,
  groups: readonly string[],
): Promise<string[]> {
  return gatewayPrincipalGroups(await resolveCallerPrincipal(tenantId, principalId), groups)
}

export function gatewayCallerGroups(
  tenantId: string,
  principalId: string | null | undefined,
  groupsHeader: string | null,
): Promise<string[]> {
  return gatewaySubjectGroups(tenantId, principalId, parseGroupsHeader(groupsHeader))
}

export async function resolveUserRoleIds(
  tenantId: string,
  groupIds: readonly string[],
  principalId?: string | null,
): Promise<string[]> {
  const principal = await resolveCallerPrincipal(tenantId, principalId)
  return resolveMatchedRoleIdsForSubject({
    tenantId,
    subjectId: principal.subjectId,
    groups: gatewayPrincipalGroups(principal, groupIds),
  })
}

const MAX_PRINCIPAL_LENGTH = 64

export function parsePrincipalHeader(header: string | null): string | null {
  if (!header) return null
  const trimmed = header.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_PRINCIPAL_LENGTH) return null
  if (!isUuidString(trimmed)) return null
  return trimmed
}

export function parseActingRoleIdsHeader(header: string | null): string[] {
  if (!header) return []
  if (header.length > MAX_HEADER_LENGTH) throw validationError("roleIds", "Invalid acting roles")
  const roles = header
    .split(",")
    .map((role) => role.trim())
    .filter(Boolean)
  if (roles.length > IntegrationAccessKey.MAX_ROLE_IDS || roles.some((role) => !isUuidString(role))) {
    throw validationError("roleIds", "Invalid acting roles")
  }
  return roles
}

export const ACTING_PERSON_UNAVAILABLE_CODE = "user_disabled"

function actingPersonUnavailable(): ApiError {
  return new ApiError(403, "This user account is disabled", ACTING_PERSON_UNAVAILABLE_CODE)
}

async function availableActingPerson(tenantId: string, principalId: string | null | undefined): Promise<ActingPerson> {
  if (!principalId) return { kind: "integration" }
  const person = await actingPerson(tenantId, principalId)
  if (person.kind === "unavailable") throw actingPersonUnavailable()
  return person
}

export async function resolveEffectiveRoleIds(
  tenantId: string,
  groups: readonly string[],
  actingRoleIds: readonly string[],
  principalId?: string | null,
): Promise<string[]> {
  if (actingRoleIds.length > 0) {
    const [keyRoleIds] = await Promise.all([
      resolveLiveTenantRoleIds(tenantId, actingRoleIds),
      availableActingPerson(tenantId, principalId),
    ])
    return keyRoleIds
  }
  return resolveUserRoleIds(tenantId, groups, principalId)
}

export async function withActingPersonRoles(
  tenantId: string,
  effectiveRoleIds: readonly string[],
  actingRoleIds: readonly string[],
  principalId?: string | null,
): Promise<CallerRoleSets> {
  if (actingRoleIds.length === 0) return [effectiveRoleIds]
  const person = await availableActingPerson(tenantId, principalId)
  return person.kind === "person" ? [effectiveRoleIds, person.roleIds] : [effectiveRoleIds]
}

async function resolveLiveTenantRoleIds(tenantId: string, candidateRoleIds: readonly string[]): Promise<string[]> {
  const unique = [...new Set(candidateRoleIds.filter((id) => typeof id === "string" && id.length > 0))]
  if (unique.length === 0) return []
  const rows = await db()
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, unique)))
  return rows.map((row) => row.id)
}
