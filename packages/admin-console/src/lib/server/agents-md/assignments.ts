import { and, asc, eq, inArray } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import {
  agentsMdRoleAssignmentTable,
  agentsMdTemplateTable,
  agentsMdUserAssignmentTable,
  roleTable,
  userTable,
} from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { ApiError } from "#lib/server/api-utils.ts"
import type { TenantExecutor } from "./db-errors"

export type AgentsMdUserAssignmentView = {
  readonly userId: string
  readonly displayName: string
  readonly email: string
  readonly templateId: string
  readonly templateName: string
}

export type AgentsMdRoleAssignmentView = {
  readonly roleId: string
  readonly roleName: string
  readonly templateId: string
  readonly templateName: string
  readonly priority: number
}

export type AgentsMdAssignmentsView = {
  readonly users: AgentsMdUserAssignmentView[]
  readonly roles: AgentsMdRoleAssignmentView[]
  readonly defaultTemplateId: string | null
}

export type AgentsMdUserAssignmentChange = {
  readonly before: AgentsMdUserAssignmentView | null
  readonly after: AgentsMdUserAssignmentView | null
}

export type AgentsMdRoleAssignmentsChange = {
  readonly before: AgentsMdRoleAssignmentView[]
  readonly after: AgentsMdRoleAssignmentView[]
}

async function requireTenantUser(tx: TenantExecutor, tenantId: string, userId: string) {
  const [user] = await tx
    .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  if (!user) throw new ApiError(404, "User not found")
  return user
}

async function requireTenantTemplate(tx: TenantExecutor, tenantId: string, templateId: string) {
  const [template] = await tx
    .select({ id: agentsMdTemplateTable.id, name: agentsMdTemplateTable.name })
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, templateId)))
    .limit(1)
  if (!template) throw new ApiError(404, "Template not found")
  return template
}

async function selectUserAssignments(
  tx: TenantExecutor,
  tenantId: string,
  userId?: string,
): Promise<AgentsMdUserAssignmentView[]> {
  const conditions = [eq(agentsMdUserAssignmentTable.tenantId, tenantId)]
  return tx
    .select({
      userId: agentsMdUserAssignmentTable.userId,
      displayName: userTable.displayName,
      email: userTable.email,
      templateId: agentsMdUserAssignmentTable.templateId,
      templateName: agentsMdTemplateTable.name,
    })
    .from(agentsMdUserAssignmentTable)
    .innerJoin(userTable, and(eq(userTable.id, agentsMdUserAssignmentTable.userId), eq(userTable.tenantId, tenantId)))
    .innerJoin(
      agentsMdTemplateTable,
      and(
        eq(agentsMdTemplateTable.tenantId, agentsMdUserAssignmentTable.tenantId),
        eq(agentsMdTemplateTable.id, agentsMdUserAssignmentTable.templateId),
      ),
    )
    .where(userId ? and(...conditions, eq(agentsMdUserAssignmentTable.userId, userId)) : and(...conditions))
    .orderBy(asc(userTable.displayName))
}

async function selectRoleAssignments(tx: TenantExecutor, tenantId: string): Promise<AgentsMdRoleAssignmentView[]> {
  return tx
    .select({
      roleId: agentsMdRoleAssignmentTable.roleId,
      roleName: roleTable.name,
      templateId: agentsMdRoleAssignmentTable.templateId,
      templateName: agentsMdTemplateTable.name,
      priority: agentsMdRoleAssignmentTable.priority,
    })
    .from(agentsMdRoleAssignmentTable)
    .innerJoin(roleTable, and(eq(roleTable.id, agentsMdRoleAssignmentTable.roleId), eq(roleTable.tenantId, tenantId)))
    .innerJoin(
      agentsMdTemplateTable,
      and(
        eq(agentsMdTemplateTable.tenantId, agentsMdRoleAssignmentTable.tenantId),
        eq(agentsMdTemplateTable.id, agentsMdRoleAssignmentTable.templateId),
      ),
    )
    .where(eq(agentsMdRoleAssignmentTable.tenantId, tenantId))
    .orderBy(asc(agentsMdRoleAssignmentTable.priority))
}

export async function listAgentsMdAssignments(tenantId: string): Promise<AgentsMdAssignmentsView> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const users = await selectUserAssignments(tx, tenantId)
    const roles = await selectRoleAssignments(tx, tenantId)
    const [fallback] = await tx
      .select({ id: agentsMdTemplateTable.id })
      .from(agentsMdTemplateTable)
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.isDefault, true)))
      .limit(1)
    return { users, roles, defaultTemplateId: fallback?.id ?? null }
  })
}

export async function listAgentsMdRoleAssignments(tenantId: string): Promise<AgentsMdRoleAssignmentView[]> {
  return withTenantDbTransaction(tenantId, (tx) => selectRoleAssignments(tx, tenantId))
}

export async function setAgentsMdUserAssignment(
  tenantId: string,
  userId: string,
  templateId: string,
): Promise<AgentsMdUserAssignmentChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    await requireTenantUser(tx, tenantId, userId)
    await requireTenantTemplate(tx, tenantId, templateId)
    const [before] = await selectUserAssignments(tx, tenantId, userId)
    await tx
      .insert(agentsMdUserAssignmentTable)
      .values({ tenantId, userId, templateId })
      .onConflictDoUpdate({
        target: [agentsMdUserAssignmentTable.tenantId, agentsMdUserAssignmentTable.userId],
        set: { templateId, updatedAt: new Date() },
      })
    const [after] = await selectUserAssignments(tx, tenantId, userId)
    return { before: before ?? null, after: after ?? null }
  })
}

export async function removeAgentsMdUserAssignment(
  tenantId: string,
  userId: string,
): Promise<AgentsMdUserAssignmentChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    await requireTenantUser(tx, tenantId, userId)
    const [before] = await selectUserAssignments(tx, tenantId, userId)
    await tx
      .delete(agentsMdUserAssignmentTable)
      .where(and(eq(agentsMdUserAssignmentTable.tenantId, tenantId), eq(agentsMdUserAssignmentTable.userId, userId)))
    return { before: before ?? null, after: null }
  })
}

async function assertRolesInTenant(tx: TenantExecutor, tenantId: string, roleIds: readonly string[]): Promise<void> {
  if (roleIds.length === 0) return
  const rows = await tx
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, [...roleIds])))
  if (rows.length !== new Set(roleIds).size) throw new ApiError(404, "Role not found")
}

async function assertTemplatesInTenant(
  tx: TenantExecutor,
  tenantId: string,
  templateIds: readonly string[],
): Promise<void> {
  const unique = [...new Set(templateIds)]
  if (unique.length === 0) return
  const rows = await tx
    .select({ id: agentsMdTemplateTable.id })
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), inArray(agentsMdTemplateTable.id, unique)))
  if (rows.length !== unique.length) throw new ApiError(404, "Template not found")
}

export async function replaceAgentsMdRoleAssignments(
  tenantId: string,
  assignments: readonly AgentsMd.RoleAssignment[],
): Promise<AgentsMdRoleAssignmentsChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    await assertRolesInTenant(
      tx,
      tenantId,
      assignments.map((entry) => entry.roleId),
    )
    await assertTemplatesInTenant(
      tx,
      tenantId,
      assignments.map((entry) => entry.templateId),
    )
    const before = await selectRoleAssignments(tx, tenantId)
    await tx.delete(agentsMdRoleAssignmentTable).where(eq(agentsMdRoleAssignmentTable.tenantId, tenantId))
    if (assignments.length > 0) {
      await tx.insert(agentsMdRoleAssignmentTable).values(
        assignments.map((entry, index) => ({
          tenantId,
          roleId: entry.roleId,
          templateId: entry.templateId,
          priority: index,
        })),
      )
    }
    const after = await selectRoleAssignments(tx, tenantId)
    return { before, after }
  })
}
