import { and, asc, eq, ne, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { agentsMdRoleAssignmentTable, agentsMdTemplateTable, agentsMdUserAssignmentTable } from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { ApiError } from "#lib/server/api-utils.ts"
import { sha256Hex } from "./content"
import { uniqueViolationConstraint, type TenantExecutor } from "./db-errors"

export type AgentsMdTemplateRecord = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly content: string
  readonly contentSha256: string
  readonly isDefault: boolean
  readonly createdBy: string | null
  readonly updatedBy: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export type AgentsMdTemplateSummary = Omit<AgentsMdTemplateRecord, "content"> & {
  readonly bytes: number
  readonly userAssignments: number
  readonly roleAssignments: number
}

export type AgentsMdTemplateChange = {
  readonly before: AgentsMdTemplateRecord | null
  readonly after: AgentsMdTemplateRecord | null
}

const NAME_CONFLICT = "A template with this name already exists"
const DEFAULT_CONFLICT = "Another change to the default template happened at the same time. Try again."
const NOT_FOUND = "Template not found"

const recordColumns = {
  id: agentsMdTemplateTable.id,
  name: agentsMdTemplateTable.name,
  description: agentsMdTemplateTable.description,
  content: agentsMdTemplateTable.content,
  contentSha256: agentsMdTemplateTable.contentSha256,
  isDefault: agentsMdTemplateTable.isDefault,
  createdBy: agentsMdTemplateTable.createdBy,
  updatedBy: agentsMdTemplateTable.updatedBy,
  createdAt: agentsMdTemplateTable.createdAt,
  updatedAt: agentsMdTemplateTable.updatedAt,
}

function conflictFrom(error: unknown): ApiError | null {
  const constraint = uniqueViolationConstraint(error)
  if (constraint === null) return null
  if (constraint.includes("one_default")) return new ApiError(409, DEFAULT_CONFLICT)
  return new ApiError(409, NAME_CONFLICT)
}

async function runMutation<T>(tenantId: string, fn: (tx: TenantExecutor) => Promise<T>): Promise<T> {
  try {
    return await withTenantDbTransaction(tenantId, fn)
  } catch (error) {
    throw conflictFrom(error) ?? error
  }
}

export async function selectTemplate(
  tx: TenantExecutor,
  tenantId: string,
  id: string,
): Promise<AgentsMdTemplateRecord | null> {
  const [row] = await tx
    .select(recordColumns)
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, id)))
    .limit(1)
  return row ?? null
}

async function requireTemplate(tx: TenantExecutor, tenantId: string, id: string): Promise<AgentsMdTemplateRecord> {
  const template = await selectTemplate(tx, tenantId, id)
  if (!template) throw new ApiError(404, NOT_FOUND)
  return template
}

async function assertNameFree(tx: TenantExecutor, tenantId: string, name: string, exceptId?: string): Promise<void> {
  const conditions = [eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.name, name)]
  const [clash] = await tx
    .select({ id: agentsMdTemplateTable.id })
    .from(agentsMdTemplateTable)
    .where(exceptId ? and(...conditions, ne(agentsMdTemplateTable.id, exceptId)) : and(...conditions))
    .limit(1)
  if (clash) throw new ApiError(409, NAME_CONFLICT)
}

export async function clearDefault(tx: TenantExecutor, tenantId: string, exceptId?: string): Promise<void> {
  const conditions = [eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.isDefault, true)]
  await tx
    .update(agentsMdTemplateTable)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(exceptId ? and(...conditions, ne(agentsMdTemplateTable.id, exceptId)) : and(...conditions))
}

export async function listAgentsMdTemplates(tenantId: string): Promise<AgentsMdTemplateSummary[]> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: agentsMdTemplateTable.id,
        name: agentsMdTemplateTable.name,
        description: agentsMdTemplateTable.description,
        contentSha256: agentsMdTemplateTable.contentSha256,
        isDefault: agentsMdTemplateTable.isDefault,
        createdBy: agentsMdTemplateTable.createdBy,
        updatedBy: agentsMdTemplateTable.updatedBy,
        createdAt: agentsMdTemplateTable.createdAt,
        updatedAt: agentsMdTemplateTable.updatedAt,
        bytes: sql<number>`octet_length(${agentsMdTemplateTable.content})::int`,
        userAssignments: sql<number>`(SELECT count(*)::int FROM ${agentsMdUserAssignmentTable} WHERE ${agentsMdUserAssignmentTable.tenantId} = ${agentsMdTemplateTable.tenantId} AND ${agentsMdUserAssignmentTable.templateId} = ${agentsMdTemplateTable.id})`,
        roleAssignments: sql<number>`(SELECT count(*)::int FROM ${agentsMdRoleAssignmentTable} WHERE ${agentsMdRoleAssignmentTable.tenantId} = ${agentsMdTemplateTable.tenantId} AND ${agentsMdRoleAssignmentTable.templateId} = ${agentsMdTemplateTable.id})`,
      })
      .from(agentsMdTemplateTable)
      .where(eq(agentsMdTemplateTable.tenantId, tenantId))
      .orderBy(asc(agentsMdTemplateTable.name))
    return rows.map((row) => ({
      ...row,
      bytes: Number(row.bytes),
      userAssignments: Number(row.userAssignments),
      roleAssignments: Number(row.roleAssignments),
    }))
  })
}

export async function getAgentsMdTemplate(tenantId: string, id: string): Promise<AgentsMdTemplateRecord | null> {
  return withTenantDbTransaction(tenantId, (tx) => selectTemplate(tx, tenantId, id))
}

export async function insertTemplate(
  tx: TenantExecutor,
  tenantId: string,
  actorId: string,
  input: AgentsMd.TemplateCreate,
): Promise<AgentsMdTemplateRecord> {
  await assertNameFree(tx, tenantId, input.name)
  if (input.isDefault) await clearDefault(tx, tenantId)
  const [created] = await tx
    .insert(agentsMdTemplateTable)
    .values({
      tenantId,
      name: input.name,
      description: input.description,
      content: input.content,
      contentSha256: sha256Hex(input.content),
      isDefault: input.isDefault,
      createdBy: actorId,
      updatedBy: actorId,
    })
    .returning(recordColumns)
  if (!created) throw new Error("AGENTS.md template was not created")
  return created
}

export async function createAgentsMdTemplate(
  tenantId: string,
  actorId: string,
  input: AgentsMd.TemplateCreate,
): Promise<AgentsMdTemplateChange> {
  return runMutation(tenantId, async (tx) => ({
    before: null,
    after: await insertTemplate(tx, tenantId, actorId, input),
  }))
}

export async function updateAgentsMdTemplate(
  tenantId: string,
  actorId: string,
  id: string,
  update: AgentsMd.TemplateUpdate,
): Promise<AgentsMdTemplateChange> {
  return runMutation(tenantId, async (tx) => {
    const before = await requireTemplate(tx, tenantId, id)
    if (update.name !== undefined && update.name !== before.name) await assertNameFree(tx, tenantId, update.name, id)
    if (update.isDefault === true && !before.isDefault) await clearDefault(tx, tenantId, id)
    const content = update.content ?? before.content
    const [after] = await tx
      .update(agentsMdTemplateTable)
      .set({
        name: update.name ?? before.name,
        description: update.description ?? before.description,
        content,
        contentSha256: sha256Hex(content),
        isDefault: update.isDefault ?? before.isDefault,
        updatedBy: actorId,
        updatedAt: new Date(),
      })
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, id)))
      .returning(recordColumns)
    if (!after) throw new ApiError(404, NOT_FOUND)
    return { before, after }
  })
}

export async function deleteAgentsMdTemplate(tenantId: string, id: string): Promise<AgentsMdTemplateChange> {
  return runMutation(tenantId, async (tx) => {
    const before = await requireTemplate(tx, tenantId, id)
    await tx
      .delete(agentsMdTemplateTable)
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, id)))
    return { before, after: null }
  })
}

export async function setAgentsMdDefault(
  tenantId: string,
  actorId: string,
  templateId: string | null,
): Promise<AgentsMdTemplateChange> {
  return runMutation(tenantId, async (tx) => {
    const [current] = await tx
      .select(recordColumns)
      .from(agentsMdTemplateTable)
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.isDefault, true)))
      .limit(1)
    const before = current ?? null
    if (templateId === null) {
      await clearDefault(tx, tenantId)
      return { before, after: null }
    }
    const target = await requireTemplate(tx, tenantId, templateId)
    if (target.isDefault) return { before, after: target }
    await clearDefault(tx, tenantId, templateId)
    const [after] = await tx
      .update(agentsMdTemplateTable)
      .set({ isDefault: true, updatedBy: actorId, updatedAt: new Date() })
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, templateId)))
      .returning(recordColumns)
    return { before, after: after ?? null }
  })
}
