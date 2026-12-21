import { createHash, randomUUID } from "node:crypto"
import { and, eq, or } from "drizzle-orm"
import { db } from "#db"
import { tenantTable, roleTable, policyTable, agentPersonaTable, userTable, roleSubjectAssignmentTable } from "#schema"
import { applyIdpDepartmentRules } from "#lib/server/department-utils.ts"
import { isUuidString } from "./idp-directory"
import { isReservedHumanIdentity } from "./service-principal"
import { generateAuditSigningKey } from "./signing-secret"
import { seedDefaultEvalSuitesIfInstalled } from "./evaluations-lifecycle"
import { applyPersonaPermissionDefaults, loadEnterprisePersonaDefaults } from "./enterprise-persona-defaults"
import { BuiltInPersonaSeeds } from "./built-in-persona-seeds"
import { mintActivationRegistrationTokenForTenant } from "./activation-registration"
import { deploymentTenantAdmission } from "#lib/deployment-tenant.ts"
import { logger } from "./server-logger"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { foreignDeploymentTenant } from "./foreign-deployment-tenant"
import { BUILT_IN_ROLES, GLOBAL_ADMINISTRATOR } from "#lib/built-in-roles.ts"
import { defaultPolicyRows } from "./default-policies"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const knownTenants = new Set<string>()
const tenantIdCache = new Map<string, string>()

function slugFromDirectoryId(directoryId: string): string {
  if (isUuidString(directoryId)) {
    return directoryId.replace(/-/g, "").slice(0, 16)
  }
  return `idp-${createHash("sha256").update(directoryId).digest("hex").slice(0, 24)}`
}

function directoryTenantWhere(directoryId: string) {
  return isUuidString(directoryId)
    ? or(eq(tenantTable.idpDirectoryId, directoryId), eq(tenantTable.entraDirectoryId, directoryId))
    : eq(tenantTable.idpDirectoryId, directoryId)
}

async function findTenantIdByDirectory(directoryId: string): Promise<string | null> {
  const [row] = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(directoryTenantWhere(directoryId))
    .limit(1)
  return row?.id ?? null
}

function rememberTenantDirectory(directoryId: string, tenantId: string): string {
  knownTenants.add(directoryId)
  tenantIdCache.set(directoryId, tenantId)
  return tenantId
}

async function resolveTenantIdAfterFailure(directoryId: string): Promise<string> {
  const recovered = await findTenantIdByDirectory(directoryId)
  if (recovered) {
    return rememberTenantDirectory(directoryId, recovered)
  }
  throw new Error("Tenant provisioning failed")
}

export async function ensureTenant(
  directoryId: string,
  idpType: string = "entra",
  bootstrapAdminGroups: string[] = [],
  bootstrapAdminSubjectId: string | null = null,
  options: { readonly tenantId?: string } = {},
): Promise<string> {
  if (knownTenants.has(directoryId)) {
    const cached = tenantIdCache.get(directoryId)
    if (cached) return cached
    const resolved = await findTenantIdByDirectory(directoryId)
    if (resolved) return rememberTenantDirectory(directoryId, resolved)
    knownTenants.delete(directoryId)
  }

  try {
    if (isUuidString(directoryId)) {
      const [existingById] = await db()
        .select({ id: tenantTable.id })
        .from(tenantTable)
        .where(eq(tenantTable.id, directoryId))
        .limit(1)

      if (existingById) {
        return rememberTenantDirectory(directoryId, existingById.id)
      }
    }

    const whereClause = directoryTenantWhere(directoryId)

    const [existing] = await db().select({ id: tenantTable.id }).from(tenantTable).where(whereClause).limit(1)

    if (existing) {
      await mintActivationRegistrationTokenForTenant(existing.id).catch(() => undefined)
      return rememberTenantDirectory(directoryId, existing.id)
    }

    const [adopted] = await db()
      .select({ id: tenantTable.id, idpDirectoryId: tenantTable.idpDirectoryId })
      .from(tenantTable)
      .where(eq(tenantTable.isDeploymentTenant, true))
      .limit(1)

    const admission = deploymentTenantAdmission({
      adoptedDirectoryId: adopted?.idpDirectoryId ?? null,
      presentedDirectoryId: directoryId,
    })
    if (admission === "refuse") {
      logger.warn("refused to provision a second deployment tenant", { presentedDirectoryId: directoryId })
      throw foreignDeploymentTenant()
    }
    if (admission === "reuse" && adopted) {
      return rememberTenantDirectory(directoryId, adopted.id)
    }

    const entraUuidForRow = isUuidString(directoryId) ? directoryId : randomUUID()

    const { encrypted: auditSigningKeyEnc } = await generateAuditSigningKey()

    const [created] = await db()
      .insert(tenantTable)
      .values({
        ...(options.tenantId ? { id: options.tenantId } : {}),
        name: process.env.APP_NAME?.trim() || "Ellmgate",
        slug: slugFromDirectoryId(directoryId),
        entraDirectoryId: entraUuidForRow,
        idpType,
        idpDirectoryId: directoryId,
        enabled: true,
        isDeploymentTenant: true,
        defaultPersonaName: "build",
        auditSigningKeyEnc,
      })
      .onConflictDoNothing()
      .returning({ id: tenantTable.id })

    let dbTenantId: string
    if (created) {
      dbTenantId = created.id
    } else {
      const [conflicted] = await db().select({ id: tenantTable.id }).from(tenantTable).where(whereClause).limit(1)
      if (!conflicted?.id) {
        throw new Error("Tenant provisioning conflict without resolvable tenant id")
      }
      dbTenantId = conflicted.id
    }

    await createDefaultRolesWithVerifiedAdmin(dbTenantId, bootstrapAdminGroups, bootstrapAdminSubjectId)

    await Promise.all([
      createDefaultPolicies(dbTenantId),
      createDefaultPersonas(dbTenantId),
      seedDefaultEvalSuitesIfInstalled(dbTenantId),
    ])

    await mintActivationRegistrationTokenForTenant(dbTenantId).catch(() => undefined)

    return rememberTenantDirectory(directoryId, dbTenantId)
  } catch (error) {
    if (error instanceof ApiError) {
      throw error
    }
    return resolveTenantIdAfterFailure(directoryId)
  }
}

export type ProvisioningRuleInput = {
  readonly tenantId: string
  readonly idpGroupIds?: readonly string[]
  readonly interactiveSignIn?: boolean
  readonly groupsClaimComplete?: boolean
}

export type ProvisionedUser = {
  readonly id: string
  readonly created: boolean
}

export async function applyProvisioningDepartmentRules(
  params: ProvisioningRuleInput,
  user: ProvisionedUser,
): Promise<void> {
  if (!user.created && params.interactiveSignIn !== true) return
  const groupIds = ReservedGroups.withoutReserved(params.idpGroupIds)
  const revokeWithoutMatch = params.interactiveSignIn === true && params.groupsClaimComplete === true
  if (groupIds.length === 0 && !revokeWithoutMatch) return
  await applyIdpDepartmentRules({ tenantId: params.tenantId, userId: user.id, groupIds, revokeWithoutMatch })
}

export async function ensureUser(
  params: ProvisioningRuleInput & {
    readonly userId: string
    readonly email: string
    readonly displayName: string
    readonly deferDepartmentRules?: boolean
  },
): Promise<ProvisionedUser | null> {
  if (isReservedHumanIdentity(params.userId)) {
    throw new ApiError(403, "Service accounts cannot sign in")
  }
  const displayName = params.displayName.trim() || params.email.split("@")[0] || "User"
  const signedInAt = new Date()
  const [created] = await db()
    .insert(userTable)
    .values({
      tenantId: params.tenantId,
      entraObjectId: params.userId,
      idpUserId: params.userId,
      email: params.email,
      displayName,
      enabled: true,
      lastLoginAt: signedInAt,
    })
    .onConflictDoNothing({ target: [userTable.tenantId, userTable.idpUserId] })
    .returning({ id: userTable.id })
  const [existing] = created
    ? []
    : await db()
        .update(userTable)
        .set({ email: params.email, displayName, entraObjectId: params.userId, lastLoginAt: signedInAt })
        .where(and(eq(userTable.tenantId, params.tenantId), eq(userTable.idpUserId, params.userId)))
        .returning({ id: userTable.id })
  const row = created ?? existing
  if (!row) return null

  const user: ProvisionedUser = { id: row.id, created: created !== undefined }
  if (params.deferDepartmentRules !== true) await applyProvisioningDepartmentRules(params, user)
  return user
}

export class TenantAdminBootstrapError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TenantAdminBootstrapError"
  }
}

async function createDefaultRolesWithVerifiedAdmin(
  tenantId: string,
  bootstrapAdminGroups: string[],
  bootstrapAdminSubjectId: string | null,
): Promise<void> {
  const subjectId = bootstrapAdminSubjectId?.trim() ?? ""
  const groups = bootstrapAdminGroups.filter((group) => typeof group === "string" && group.trim().length > 0)
  if (groups.length === 0 && subjectId.length === 0) {
    throw new TenantAdminBootstrapError("tenant provisioning requires a trusted bootstrap administrator")
  }

  await db().transaction(async (tx) => {
    await createDefaultRoles(tenantId, groups, tx)

    const [adminRole] = await tx
      .select({ id: roleTable.id, applicability: roleTable.applicability })
      .from(roleTable)
      .where(
        and(eq(roleTable.tenantId, tenantId), eq(roleTable.name, GLOBAL_ADMINISTRATOR), eq(roleTable.isSystem, true)),
      )
      .limit(1)
    if (!adminRole) {
      throw new TenantAdminBootstrapError("seeded Global Administrator role missing after provisioning")
    }

    if (subjectId.length > 0) {
      await tx
        .insert(roleSubjectAssignmentTable)
        .values({
          tenantId,
          roleId: adminRole.id,
          subjectId,
          status: "active",
          source: "tenant_provisioning",
          assignedBy: "tenant_provisioning",
          reason: "first administrator assigned during tenant provisioning",
        })
        .onConflictDoNothing()
      await tx.update(roleTable).set({ applicability: "explicit_subjects" }).where(eq(roleTable.id, adminRole.id))
    }

    const assignments = subjectId.length
      ? await tx
          .select({ id: roleSubjectAssignmentTable.id })
          .from(roleSubjectAssignmentTable)
          .where(
            and(eq(roleSubjectAssignmentTable.roleId, adminRole.id), eq(roleSubjectAssignmentTable.status, "active")),
          )
          .limit(1)
      : []

    const hasVerifiedAdmin = assignments.length > 0 || groups.length > 0
    if (!hasVerifiedAdmin) {
      throw new TenantAdminBootstrapError("tenant provisioning produced no verified administrator")
    }
  })
}

async function createDefaultRoles(
  tenantId: string,
  bootstrapAdminGroups: string[] = [],
  executor: { select: typeof db extends never ? never : ReturnType<typeof db>["select"] } | null = null,
): Promise<void> {
  const conn = (executor ?? db()) as ReturnType<typeof db>
  const [existingRole] = await conn
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(eq(roleTable.tenantId, tenantId))
    .limit(1)
  if (existingRole) return

  await conn
    .insert(roleTable)
    .values(
      BUILT_IN_ROLES.map((role) => ({
        tenantId,
        name: role.name,
        applicability: role.applicability,
        idpGroupIds: role.name === GLOBAL_ADMINISTRATOR ? bootstrapAdminGroups : [],
        permissions: { ...role.permissions },
        isSystem: true,
      })),
    )
    .onConflictDoNothing()
}

async function createDefaultPolicies(tenantId: string): Promise<void> {
  const [existingPolicy] = await db()
    .select({ id: policyTable.id })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
    .limit(1)
  if (existingPolicy) return

  await db().insert(policyTable).values(defaultPolicyRows(tenantId))
}

async function createDefaultPersonas(tenantId: string): Promise<void> {
  const [existingPersona] = await db()
    .select({ id: agentPersonaTable.id })
    .from(agentPersonaTable)
    .where(eq(agentPersonaTable.tenantId, tenantId))
    .limit(1)
  if (existingPersona) return

  const contributions = await loadEnterprisePersonaDefaults()

  const personas: (typeof agentPersonaTable.$inferInsert)[] = BuiltInPersonaSeeds.seeds(tenantId)

  await db()
    .insert(agentPersonaTable)
    .values(
      personas.map((persona) => ({
        ...persona,
        permission: applyPersonaPermissionDefaults(persona.name, persona.permission ?? {}, contributions),
      })),
    )
}
