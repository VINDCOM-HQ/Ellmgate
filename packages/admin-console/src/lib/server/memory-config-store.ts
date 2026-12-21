import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { llmConfigTable, memoryConfigTable } from "#schema"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type MemoryConfigRow = typeof memoryConfigTable.$inferSelect

type MemoryConfigColumns = Omit<typeof memoryConfigTable.$inferInsert, "id" | "tenantId" | "createdAt" | "updatedAt">

export type MemoryConfigChange = {
  readonly before: MemoryConfig.Settings
  readonly after: MemoryConfig.Settings
  readonly created: boolean
}

export const MEMORY_CONFIG_DEFAULTS: MemoryConfig.Settings = MemoryConfig.DEFAULTS

export const COMPACTION_MODEL_UNAVAILABLE_MESSAGE =
  "The compaction model must be an enabled model in this organisation's model catalogue."

export const GATEWAY_RETENTION_CONFIRMATION_MESSAGE =
  "Turning on or shortening web app conversation deletion must be confirmed, because it deletes conversations for everyone."

export type SaveMemoryConfigOptions = {
  readonly gatewayRetentionConfirmed: boolean
}

function sameModel(left: MemoryConfig.ModelRef | null, right: MemoryConfig.ModelRef | null): boolean {
  return left?.providerId === right?.providerId && left?.modelId === right?.modelId
}

function nullableInRange(value: number | null, min: number, max: number): number | null {
  if (value === null) return null
  return Number.isInteger(value) && value >= min && value <= max ? value : null
}

function compactionModelFromRow(row: MemoryConfigRow): MemoryConfig.ModelRef | null {
  if (!row.compactionModelProvider || !row.compactionModelId) return null
  return { providerId: row.compactionModelProvider, modelId: row.compactionModelId }
}

export function rowToMemorySettings(row: MemoryConfigRow): MemoryConfig.Settings {
  return {
    autoCompaction: row.autoCompaction,
    outputPruning: row.outputPruning,
    compactionThresholdPercent: nullableInRange(
      row.compactionThresholdPercent,
      MemoryConfig.THRESHOLD_PERCENT_MIN,
      MemoryConfig.THRESHOLD_PERCENT_MAX,
    ),
    compactionModel: compactionModelFromRow(row),
    localSessionRetentionDays: nullableInRange(
      row.localSessionRetentionDays,
      MemoryConfig.RETENTION_DAYS_MIN,
      MemoryConfig.RETENTION_DAYS_MAX,
    ),
    gatewaySessionRetentionDays: nullableInRange(
      row.gatewaySessionRetentionDays,
      MemoryConfig.RETENTION_DAYS_MIN,
      MemoryConfig.RETENTION_DAYS_MAX,
    ),
    personalisationEnabled: row.personalisationEnabled,
    maxMemoriesPerUser: row.maxMemoriesPerUser,
    memoryRetentionDays: row.memoryRetentionDays,
    autoExtractMemories: row.autoExtractMemories,
  }
}

export function settingsToColumns(settings: MemoryConfig.Settings): MemoryConfigColumns {
  return {
    autoCompaction: settings.autoCompaction,
    outputPruning: settings.outputPruning,
    compactionThresholdPercent: settings.compactionThresholdPercent,
    compactionModelProvider: settings.compactionModel?.providerId ?? null,
    compactionModelId: settings.compactionModel?.modelId ?? null,
    localSessionRetentionDays: settings.localSessionRetentionDays,
    gatewaySessionRetentionDays: settings.gatewaySessionRetentionDays,
    personalisationEnabled: settings.personalisationEnabled,
    maxMemoriesPerUser: settings.maxMemoriesPerUser,
    memoryRetentionDays: settings.memoryRetentionDays,
    autoExtractMemories: settings.autoExtractMemories,
  }
}

export function toAgentMemoryPayload(row: MemoryConfigRow | undefined): MemoryConfig.Managed | undefined {
  return row ? MemoryConfig.toManaged(rowToMemorySettings(row)) : undefined
}

export function toGatewayContextPolicy(row: MemoryConfigRow | undefined): MemoryConfig.ContextPolicy {
  return MemoryConfig.toContextPolicy(row ? rowToMemorySettings(row) : MEMORY_CONFIG_DEFAULTS)
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<MemoryConfigRow | undefined> {
  const [row] = await tx.select().from(memoryConfigTable).where(eq(memoryConfigTable.tenantId, tenantId)).limit(1)
  return row
}

export async function isEnabledCatalogueModel(
  tx: TenantExecutor,
  tenantId: string,
  model: MemoryConfig.ModelRef,
): Promise<boolean> {
  const [match] = await tx
    .select({ id: llmConfigTable.id })
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, tenantId),
        eq(llmConfigTable.providerId, model.providerId),
        eq(llmConfigTable.modelId, model.modelId),
        eq(llmConfigTable.enabled, true),
        EditionLimitState.excludingModels(await EditionLimitState.pausedModelIds(tenantId)),
      ),
    )
    .limit(1)
  return match !== undefined
}

export async function loadMemoryRow(tenantId: string): Promise<MemoryConfigRow | undefined> {
  return withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
}

export async function loadMemoryConfig(tenantId: string): Promise<MemoryConfig.Settings> {
  const row = await loadMemoryRow(tenantId)
  return row ? rowToMemorySettings(row) : MEMORY_CONFIG_DEFAULTS
}

export async function loadGatewayContextPolicy(tenantId: string): Promise<MemoryConfig.ContextPolicy> {
  return toGatewayContextPolicy(await loadMemoryRow(tenantId))
}

async function assertUsableCompactionModel(
  tx: TenantExecutor,
  tenantId: string,
  stored: MemoryConfig.ModelRef | null,
  requested: MemoryConfig.ModelRef | null | undefined,
): Promise<void> {
  if (!requested || sameModel(stored, requested)) return
  if (!(await isEnabledCatalogueModel(tx, tenantId, requested))) {
    throw validationError("compactionModel", COMPACTION_MODEL_UNAVAILABLE_MESSAGE)
  }
}

export async function saveMemoryConfig(
  tenantId: string,
  update: MemoryConfig.Update,
  options: SaveMemoryConfigOptions = { gatewayRetentionConfirmed: false },
): Promise<MemoryConfigChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    const before = existing ? rowToMemorySettings(existing) : MEMORY_CONFIG_DEFAULTS
    await assertUsableCompactionModel(tx, tenantId, before.compactionModel, update.compactionModel)
    const next = MemoryConfig.applyUpdate(before, update)
    if (
      !options.gatewayRetentionConfirmed &&
      MemoryConfig.tightensGatewayRetention(before.gatewaySessionRetentionDays, next.gatewaySessionRetentionDays)
    ) {
      throw new ApiError(409, GATEWAY_RETENTION_CONFIRMATION_MESSAGE)
    }
    const columns = settingsToColumns(next)
    await tx
      .insert(memoryConfigTable)
      .values({ tenantId, ...columns })
      .onConflictDoUpdate({ target: memoryConfigTable.tenantId, set: { ...columns, updatedAt: new Date() } })
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Memory configuration was not saved")
    return { before, after: rowToMemorySettings(saved), created: !existing }
  })
}
