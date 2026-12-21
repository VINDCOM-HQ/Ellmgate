import { and, eq, lte } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import {
  policyTable,
  toolPermissionTable,
  llmConfigTable,
  agentPersonaTable,
  mcpServerTable,
  declarativePluginTable,
  managedCommandTable,
  managedSkillTable,
  memoryConfigTable,
  webSearchPolicyTable,
  tokenLimitTable,
  securityConfigTable,
  advisorConfigTable,
} from "#schema"
import { safeTableFallback } from "#lib/server/api-utils.ts"
import { inCreationOrder } from "#lib/server/provider-default-model.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { logger } from "#lib/server/server-logger.ts"
import { loadPagePreviewsSwitch } from "#lib/server/document-settings-store.ts"
import { PersonaAvailability } from "./persona-availability"

export type LlmConfigWithProvider = typeof llmConfigTable.$inferSelect & {
  readonly providerConfig: Record<string, unknown>
}

export type AgentConfigSources = {
  readonly policies: (typeof policyTable.$inferSelect)[]
  readonly toolPermissions: (typeof toolPermissionTable.$inferSelect)[]
  readonly llmConfigs: LlmConfigWithProvider[]
  readonly personas: (typeof agentPersonaTable.$inferSelect)[]
  readonly mcpServers: (typeof mcpServerTable.$inferSelect)[]
  readonly commands: (typeof managedCommandTable.$inferSelect)[]
  readonly skills: (typeof managedSkillTable.$inferSelect)[]
  readonly memory: typeof memoryConfigTable.$inferSelect | undefined
  readonly webSearch: (typeof webSearchPolicyTable.$inferSelect)[]
  readonly tokenLimits: (typeof tokenLimitTable.$inferSelect)[]
  readonly security: typeof securityConfigTable.$inferSelect | undefined
  readonly advisor: typeof advisorConfigTable.$inferSelect | undefined
  readonly declarativePlugins: (typeof declarativePluginTable.$inferSelect)[]
  readonly pagePreviewsToModel: boolean
  readonly personaAvailability: PersonaAvailability.Row[]
}

function seedFailed(section: string, error: unknown): never[] {
  logger.warn("agent config defaults could not be seeded", { section, error })
  return []
}

async function seededSecurity(
  tenantId: string,
  rows: (typeof securityConfigTable.$inferSelect)[],
): Promise<typeof securityConfigTable.$inferSelect | undefined> {
  if (rows[0]) return rows[0]
  const seeded = await db()
    .insert(securityConfigTable)
    .values({ tenantId })
    .onConflictDoNothing({ target: securityConfigTable.tenantId })
    .returning()
    .catch((error: unknown) => seedFailed("security", error))
  return seeded[0]
}

async function seededAdvisor(
  tenantId: string,
  rows: (typeof advisorConfigTable.$inferSelect)[],
): Promise<typeof advisorConfigTable.$inferSelect | undefined> {
  if (rows[0]) return rows[0]
  const seeded = await db()
    .insert(advisorConfigTable)
    .values({ tenantId })
    .onConflictDoNothing({ target: advisorConfigTable.tenantId })
    .returning()
    .catch((error: unknown) => seedFailed("advisor", error))
  return seeded[0]
}

async function withProviderConfig(
  tenantId: string,
  rows: (typeof llmConfigTable.$inferSelect)[],
): Promise<LlmConfigWithProvider[]> {
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      providerConfig: await readTenantField<Record<string, unknown>>(
        row.providerConfigEnc,
        tenantId,
        {},
        "llm_config.provider_config",
      ),
    })),
  )
}

export async function loadAgentConfigSources(
  tenantId: string,
  now: Date,
  seedDefaults: boolean,
): Promise<AgentConfigSources> {
  const [
    policies,
    toolPermissions,
    llmConfigs,
    personas,
    mcpServers,
    commands,
    skills,
    memory,
    webSearch,
    tokenLimits,
    security,
    advisor,
    declarativePlugins,
    pagePreviewsToModel,
    personaAvailability,
  ] = await Promise.all([
    db().select().from(policyTable).where(eq(policyTable.tenantId, tenantId)),
    db().select().from(toolPermissionTable).where(eq(toolPermissionTable.tenantId, tenantId)),
    db().select().from(llmConfigTable).where(eq(llmConfigTable.tenantId, tenantId)),
    db().select().from(agentPersonaTable).where(eq(agentPersonaTable.tenantId, tenantId)),
    db().select().from(mcpServerTable).where(eq(mcpServerTable.tenantId, tenantId)),
    db().select().from(managedCommandTable).where(eq(managedCommandTable.tenantId, tenantId)),
    db().select().from(managedSkillTable).where(eq(managedSkillTable.tenantId, tenantId)),
    db().select().from(memoryConfigTable).where(eq(memoryConfigTable.tenantId, tenantId)).limit(1),
    db().select().from(webSearchPolicyTable).where(eq(webSearchPolicyTable.tenantId, tenantId)).limit(1),
    db()
      .select()
      .from(tokenLimitTable)
      .where(
        and(
          eq(tokenLimitTable.tenantId, tenantId),
          eq(tokenLimitTable.enabled, true),
          lte(tokenLimitTable.startsAt, now),
        ),
      ),
    db()
      .select()
      .from(securityConfigTable)
      .where(eq(securityConfigTable.tenantId, tenantId))
      .limit(1)
      .catch(safeTableFallback<(typeof securityConfigTable.$inferSelect)[]>([])),
    db()
      .select()
      .from(advisorConfigTable)
      .where(eq(advisorConfigTable.tenantId, tenantId))
      .limit(1)
      .catch(safeTableFallback<(typeof advisorConfigTable.$inferSelect)[]>([])),
    withTenantDbTransaction(tenantId, (tx) =>
      tx.select().from(declarativePluginTable).where(eq(declarativePluginTable.tenantId, tenantId)),
    ).catch(safeTableFallback<(typeof declarativePluginTable.$inferSelect)[]>([])),
    loadPagePreviewsSwitch(tenantId),
    PersonaAvailability.load(tenantId),
  ])
  return {
    policies,
    toolPermissions,
    llmConfigs: await withProviderConfig(tenantId, inCreationOrder(llmConfigs)),
    personas,
    mcpServers,
    commands,
    skills,
    memory: memory[0],
    webSearch,
    tokenLimits,
    security: seedDefaults ? await seededSecurity(tenantId, security) : security[0],
    advisor: seedDefaults ? await seededAdvisor(tenantId, advisor) : advisor[0],
    declarativePlugins,
    pagePreviewsToModel,
    personaAvailability,
  }
}
