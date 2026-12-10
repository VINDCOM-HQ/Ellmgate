import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, inArray, lte, or, isNull, gt, sql, asc } from "drizzle-orm"
import { db } from "#db"
import {
  departmentTable,
  userDepartmentMembershipTable,
  userTable,
  departmentIdpRuleTable,
  usageAdjustmentTable,
} from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { buildDepartmentPath, pathMatchesSubtree, selectPrimaryMembershipAt } from "#lib/server/department-logic.ts"
import type { Department } from "@vindcom/platform-core/schemas/department"
import type { DepartmentIdpRules } from "#lib/department-idp-rules.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export interface ResolvedDepartmentAttribution {
  departmentId: string
  costCentre: string
  membershipId: string
}

export async function getDepartmentById(tenantId: string, departmentId: string) {
  const [row] = await db()
    .select()
    .from(departmentTable)
    .where(and(eq(departmentTable.id, departmentId), eq(departmentTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

export async function listDepartments(tenantId: string, includeArchived = false) {
  const rows = await db()
    .select()
    .from(departmentTable)
    .where(eq(departmentTable.tenantId, tenantId))
    .orderBy(asc(departmentTable.path))

  if (includeArchived) return rows
  return rows.filter((row) => row.status === "active")
}

export async function createDepartment(
  tenantId: string,
  input: Department.Create,
): Promise<typeof departmentTable.$inferSelect> {
  let parentPath: string | null = null
  if (input.parentDepartmentId) {
    const parent = await getDepartmentById(tenantId, input.parentDepartmentId)
    if (!parent) throw validationError("parentDepartmentId", "Parent department not found")
    if (parent.status !== "active") throw validationError("parentDepartmentId", "Parent department is archived")
    parentPath = parent.path
  }

  const id = crypto.randomUUID()
  const path = buildDepartmentPath(parentPath, id)

  const [created] = await db()
    .insert(departmentTable)
    .values({
      id,
      tenantId,
      name: input.name,
      code: input.code,
      costCentre: input.costCentre,
      glAccount: input.glAccount ?? null,
      parentDepartmentId: input.parentDepartmentId ?? null,
      path,
      budgetOwnerUserId: input.budgetOwnerUserId ?? null,
      externalSource: input.externalSource ?? null,
      externalId: input.externalId ?? null,
      status: "active",
    })
    .returning()

  return created!
}

export async function updateDepartment(
  tenantId: string,
  departmentId: string,
  input: Department.Update,
): Promise<typeof departmentTable.$inferSelect> {
  const existing = await getDepartmentById(tenantId, departmentId)
  if (!existing) throw new ApiError(404, "Department not found")

  let path = existing.path
  let parentDepartmentId = existing.parentDepartmentId

  if (input.parentDepartmentId !== undefined) {
    if (input.parentDepartmentId === departmentId) {
      throw validationError("parentDepartmentId", "Department cannot be its own parent")
    }
    if (input.parentDepartmentId) {
      const parent = await getDepartmentById(tenantId, input.parentDepartmentId)
      if (!parent) throw validationError("parentDepartmentId", "Parent department not found")
      if (pathMatchesSubtree(parent.path, existing.path)) {
        throw validationError("parentDepartmentId", "Cannot move department under its own subtree")
      }
      parentDepartmentId = input.parentDepartmentId
      path = buildDepartmentPath(parent.path, departmentId)
    } else {
      parentDepartmentId = null
      path = buildDepartmentPath(null, departmentId)
    }
  }

  const [updated] = await db()
    .update(departmentTable)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.code !== undefined ? { code: input.code } : {}),
      ...(input.costCentre !== undefined ? { costCentre: input.costCentre } : {}),
      ...(input.glAccount !== undefined ? { glAccount: input.glAccount } : {}),
      ...(input.budgetOwnerUserId !== undefined ? { budgetOwnerUserId: input.budgetOwnerUserId } : {}),
      ...(input.externalSource !== undefined ? { externalSource: input.externalSource } : {}),
      ...(input.externalId !== undefined ? { externalId: input.externalId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      parentDepartmentId,
      path,
    })
    .where(and(eq(departmentTable.id, departmentId), eq(departmentTable.tenantId, tenantId)))
    .returning()

  if (path !== existing.path) {
    await rebuildDescendantPaths(tenantId, existing.path, path)
  }

  return updated!
}

async function rebuildDescendantPaths(tenantId: string, oldPrefix: string, newPrefix: string): Promise<void> {
  const descendants = await db()
    .select()
    .from(departmentTable)
    .where(and(eq(departmentTable.tenantId, tenantId), sql`${departmentTable.path} LIKE ${`${oldPrefix}/%`}`))

  for (const row of descendants) {
    const suffix = row.path.slice(oldPrefix.length)
    await db()
      .update(departmentTable)
      .set({ path: `${newPrefix}${suffix}` })
      .where(eq(departmentTable.id, row.id))
  }
}

export async function archiveDepartment(tenantId: string, departmentId: string) {
  return updateDepartment(tenantId, departmentId, { status: "archived" })
}

export async function getDepartmentSubtreeIds(tenantId: string, rootDepartmentId: string): Promise<string[]> {
  const root = await getDepartmentById(tenantId, rootDepartmentId)
  if (!root) return []
  const rows = await db()
    .select({ id: departmentTable.id, path: departmentTable.path })
    .from(departmentTable)
    .where(eq(departmentTable.tenantId, tenantId))
  return rows.filter((row) => pathMatchesSubtree(row.path, root.path)).map((row) => row.id)
}

export interface UserPrimaryDepartment {
  userId: string
  departmentId: string
  departmentName: string
  departmentCode: string
}

export async function listCurrentPrimaryDepartmentsForTenant(
  tenantId: string,
  at: Date = new Date(nowMs()),
): Promise<UserPrimaryDepartment[]> {
  const rows = await db()
    .select({
      userId: userDepartmentMembershipTable.userId,
      isPrimary: userDepartmentMembershipTable.isPrimary,
      effectiveFrom: userDepartmentMembershipTable.effectiveFrom,
      effectiveTo: userDepartmentMembershipTable.effectiveTo,
      departmentId: userDepartmentMembershipTable.departmentId,
      departmentName: departmentTable.name,
      departmentCode: departmentTable.code,
      status: departmentTable.status,
    })
    .from(userDepartmentMembershipTable)
    .innerJoin(departmentTable, eq(userDepartmentMembershipTable.departmentId, departmentTable.id))
    .where(eq(userDepartmentMembershipTable.tenantId, tenantId))

  const grouped = new Map<string, typeof rows>()
  for (const row of rows) {
    const existing = grouped.get(row.userId) ?? []
    existing.push(row)
    grouped.set(row.userId, existing)
  }

  const result: UserPrimaryDepartment[] = []
  for (const [userId, userRows] of grouped) {
    const selected = selectPrimaryMembershipAt(userRows, at)
    if (!selected || selected.status !== "active") continue
    result.push({
      userId,
      departmentId: selected.departmentId,
      departmentName: selected.departmentName,
      departmentCode: selected.departmentCode,
    })
  }

  return result
}

export async function listUserMemberships(tenantId: string, userId: string) {
  return db()
    .select()
    .from(userDepartmentMembershipTable)
    .where(and(eq(userDepartmentMembershipTable.tenantId, tenantId), eq(userDepartmentMembershipTable.userId, userId)))
    .orderBy(asc(userDepartmentMembershipTable.effectiveFrom))
}

export async function assignPrimaryDepartment(input: {
  tenantId: string
  userId: string
  departmentId: string
  effectiveFrom?: Date
  source?: Department.MembershipSource
}): Promise<typeof userDepartmentMembershipTable.$inferSelect> {
  const department = await getDepartmentById(input.tenantId, input.departmentId)
  if (!department || department.status !== "active") {
    throw validationError("departmentId", "Department not found or archived")
  }

  const [user] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
    .limit(1)
  if (!user) throw new ApiError(404, "User not found")

  const effectiveFrom = input.effectiveFrom ?? new Date(nowMs())
  const source = input.source ?? "manual"

  const existing = await db()
    .select()
    .from(userDepartmentMembershipTable)
    .where(
      and(
        eq(userDepartmentMembershipTable.tenantId, input.tenantId),
        eq(userDepartmentMembershipTable.userId, input.userId),
        eq(userDepartmentMembershipTable.isPrimary, true),
        or(
          isNull(userDepartmentMembershipTable.effectiveTo),
          gt(userDepartmentMembershipTable.effectiveTo, effectiveFrom),
        ),
      ),
    )

  for (const row of existing) {
    if (row.effectiveFrom.getTime() >= effectiveFrom.getTime()) continue
    await db()
      .update(userDepartmentMembershipTable)
      .set({ effectiveTo: effectiveFrom })
      .where(eq(userDepartmentMembershipTable.id, row.id))
  }

  const [created] = await db()
    .insert(userDepartmentMembershipTable)
    .values({
      tenantId: input.tenantId,
      userId: input.userId,
      departmentId: input.departmentId,
      isPrimary: true,
      effectiveFrom,
      source,
    })
    .returning()

  return created!
}

export async function resolvePrimaryDepartmentAt(
  tenantId: string,
  userId: string,
  at: Date = new Date(nowMs()),
): Promise<ResolvedDepartmentAttribution | null> {
  const memberships = await db()
    .select({
      id: userDepartmentMembershipTable.id,
      isPrimary: userDepartmentMembershipTable.isPrimary,
      effectiveFrom: userDepartmentMembershipTable.effectiveFrom,
      effectiveTo: userDepartmentMembershipTable.effectiveTo,
      departmentId: userDepartmentMembershipTable.departmentId,
      costCentre: departmentTable.costCentre,
      status: departmentTable.status,
    })
    .from(userDepartmentMembershipTable)
    .innerJoin(departmentTable, eq(userDepartmentMembershipTable.departmentId, departmentTable.id))
    .where(and(eq(userDepartmentMembershipTable.tenantId, tenantId), eq(userDepartmentMembershipTable.userId, userId)))

  const selected = selectPrimaryMembershipAt(memberships, at)
  if (!selected || selected.status !== "active") return null

  return {
    departmentId: selected.departmentId,
    costCentre: selected.costCentre,
    membershipId: selected.id,
  }
}

export async function resolveUserDbId(tenantId: string, idpUserId: string): Promise<string | null> {
  const [user] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.idpUserId, idpUserId)))
    .limit(1)
  return user?.id ?? null
}

export async function importDepartmentAssignments(
  tenantId: string,
  rows: Array<{ email: string; departmentCode: string; effectiveFrom?: string }>,
): Promise<{ assigned: number; skipped: number }> {
  let assigned = 0
  let skipped = 0

  for (const row of rows) {
    const [user] = await db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), eq(userTable.email, row.email.toLowerCase())))
      .limit(1)
    const [department] = await db()
      .select({ id: departmentTable.id })
      .from(departmentTable)
      .where(and(eq(departmentTable.tenantId, tenantId), eq(departmentTable.code, row.departmentCode)))
      .limit(1)

    if (!user || !department) {
      skipped += 1
      continue
    }

    await assignPrimaryDepartment({
      tenantId,
      userId: user.id,
      departmentId: department.id,
      effectiveFrom: row.effectiveFrom ? new Date(row.effectiveFrom) : new Date(nowMs()),
      source: "import",
    })
    assigned += 1
  }

  return { assigned, skipped }
}

export async function listIdpRules(tenantId: string) {
  return db()
    .select()
    .from(departmentIdpRuleTable)
    .where(eq(departmentIdpRuleTable.tenantId, tenantId))
    .orderBy(asc(departmentIdpRuleTable.priority))
}

export async function getIdpRule(tenantId: string, ruleId: string) {
  const [rule] = await db()
    .select()
    .from(departmentIdpRuleTable)
    .where(and(eq(departmentIdpRuleTable.tenantId, tenantId), eq(departmentIdpRuleTable.id, ruleId)))
    .limit(1)
  return rule ?? null
}

export async function createIdpRule(tenantId: string, input: Department.IdpRuleCreate, id?: string) {
  const department = await getDepartmentById(tenantId, input.departmentId)
  if (!department) throw validationError("departmentId", "Department not found")

  const [created] = await db()
    .insert(departmentIdpRuleTable)
    .values({
      ...(id === undefined ? {} : { id }),
      tenantId,
      departmentId: input.departmentId,
      idpGroupId: input.idpGroupId,
      priority: input.priority,
      enabled: input.enabled,
    })
    .returning()
  return created!
}

export async function updateIdpRule(tenantId: string, ruleId: string, change: DepartmentIdpRules.Update) {
  const [updated] = await db()
    .update(departmentIdpRuleTable)
    .set({
      ...(change.priority === undefined ? {} : { priority: change.priority }),
      ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
    })
    .where(and(eq(departmentIdpRuleTable.tenantId, tenantId), eq(departmentIdpRuleTable.id, ruleId)))
    .returning()
  return updated ?? null
}

export async function deleteIdpRule(tenantId: string, ruleId: string) {
  const [deleted] = await db()
    .delete(departmentIdpRuleTable)
    .where(and(eq(departmentIdpRuleTable.tenantId, tenantId), eq(departmentIdpRuleTable.id, ruleId)))
    .returning()
  return deleted ?? null
}

export async function resolveDepartmentFromIdpGroups(
  tenantId: string,
  groupIds: readonly string[],
): Promise<string | null> {
  if (groupIds.length === 0) return null
  const rules = await db()
    .select()
    .from(departmentIdpRuleTable)
    .where(
      and(
        eq(departmentIdpRuleTable.tenantId, tenantId),
        eq(departmentIdpRuleTable.enabled, true),
        inArray(departmentIdpRuleTable.idpGroupId, [...groupIds]),
      ),
    )
    .orderBy(asc(departmentIdpRuleTable.priority))

  return rules[0]?.departmentId ?? null
}

export async function createUsageAdjustment(
  tenantId: string,
  createdByUserId: string,
  input: Department.UsageAdjustmentCreate,
) {
  if (input.departmentId) {
    const department = await getDepartmentById(tenantId, input.departmentId)
    if (!department) throw validationError("departmentId", "Department not found")
  }

  const [created] = await db()
    .insert(usageAdjustmentTable)
    .values({
      tenantId,
      departmentId: input.departmentId ?? null,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      costMicroCentsDelta: input.costMicroCentsDelta,
      tokenDelta: input.tokenDelta,
      reason: input.reason,
      createdByUserId,
    })
    .returning()

  return created!
}

export async function getUsageAdjustment(tenantId: string, adjustmentId: string) {
  const [adjustment] = await db()
    .select()
    .from(usageAdjustmentTable)
    .where(and(eq(usageAdjustmentTable.tenantId, tenantId), eq(usageAdjustmentTable.id, adjustmentId)))
    .limit(1)
  return adjustment ?? null
}

export async function listUsageAdjustments(tenantId: string, from: string, to: string) {
  return db()
    .select()
    .from(usageAdjustmentTable)
    .where(
      and(
        eq(usageAdjustmentTable.tenantId, tenantId),
        lte(usageAdjustmentTable.periodStart, to),
        sql`${usageAdjustmentTable.periodEnd} >= ${from}`,
      ),
    )
}
