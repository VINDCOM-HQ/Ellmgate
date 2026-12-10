import { eq } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  policyTable,
  llmConfigTable,
  toolPermissionTable,
  agentPersonaTable,
  mcpServerTable,
  managedConfigListTable,
  managedCommandTable,
  managedSkillTable,
  memoryConfigTable,
  memoryPolicyTable,
  webSearchPolicyTable,
  documentSettingsTable,
} from "#schema"
import { computeETag, missingTableFallback, safeTableFallback } from "./api-utils"

export async function computeConfigVersion(tenantId: string): Promise<string> {
  const results = await Promise.all([
    db().select({ updatedAt: policyTable.updatedAt }).from(policyTable).where(eq(policyTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: llmConfigTable.updatedAt })
      .from(llmConfigTable)
      .where(eq(llmConfigTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: toolPermissionTable.updatedAt })
      .from(toolPermissionTable)
      .where(eq(toolPermissionTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: agentPersonaTable.updatedAt })
      .from(agentPersonaTable)
      .where(eq(agentPersonaTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: mcpServerTable.updatedAt })
      .from(mcpServerTable)
      .where(eq(mcpServerTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedConfigListTable.updatedAt })
      .from(managedConfigListTable)
      .where(eq(managedConfigListTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedCommandTable.updatedAt })
      .from(managedCommandTable)
      .where(eq(managedCommandTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: managedSkillTable.updatedAt })
      .from(managedSkillTable)
      .where(eq(managedSkillTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: memoryConfigTable.updatedAt })
      .from(memoryConfigTable)
      .where(eq(memoryConfigTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: webSearchPolicyTable.updatedAt })
      .from(webSearchPolicyTable)
      .where(eq(webSearchPolicyTable.tenantId, tenantId)),
    db()
      .select({ updatedAt: documentSettingsTable.updatedAt })
      .from(documentSettingsTable)
      .where(eq(documentSettingsTable.tenantId, tenantId))
      .catch(missingTableFallback([] as { updatedAt: Date | null }[])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx
        .select({ updatedAt: memoryPolicyTable.updatedAt })
        .from(memoryPolicyTable)
        .where(eq(memoryPolicyTable.tenantId, tenantId)),
    ).catch(safeTableFallback([] as { updatedAt: Date | null }[])),
  ])

  const timestamps = results.flat().map((r) => r.updatedAt?.getTime() ?? 0)
  return await computeETag(timestamps)
}
