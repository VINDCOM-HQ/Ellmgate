import { eq } from "drizzle-orm"
import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { memoryConfigTable } from "#schema"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import {
  isEnabledCatalogueModel,
  MEMORY_CONFIG_DEFAULTS,
  rowToMemorySettings,
  settingsToColumns,
} from "#lib/server/memory-config-store.ts"
import { buildMemoryConfigAuditDetails, type MemoryConfigAuditDetails } from "#lib/server/memory-config-audit.ts"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export type MemoryPackStrategy = "skip" | "overwrite"

export type MemoryPackApplyResult = {
  created: number
  updated: number
  skipped: number
  errors: string[]
  notes: string[]
}

export type MemoryPackApplied = {
  readonly result: MemoryPackApplyResult
  readonly audit: MemoryConfigAuditDetails | null
}

export const MODEL_UNAVAILABLE_NOTE =
  "The pack's compaction model is not an enabled model here, so each conversation's own model will be used."
export const EXISTING_SETTINGS_KEPT_NOTE =
  "This organisation already has context and sessions settings, so they were kept. Choose overwrite to replace them."
export const MEMORY_IMPORT_FAILED_MESSAGE = "The context and sessions settings could not be imported."

const PositiveInt = z.number().int().positive()

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function parsedOrNull<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value)
  return result.success ? result.data : null
}

function positiveIntOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback
}

export function parsePackMemorySettings(data: Record<string, unknown>): MemoryConfig.Settings {
  return {
    autoCompaction: boolOr(data.autoCompaction, MEMORY_CONFIG_DEFAULTS.autoCompaction),
    outputPruning: boolOr(data.outputPruning, MEMORY_CONFIG_DEFAULTS.outputPruning),
    compactionThresholdPercent: parsedOrNull(MemoryConfig.ThresholdPercent, data.compactionThresholdPercent),
    compactionModel: parsedOrNull(MemoryConfig.ModelRef, data.compactionModel),
    localSessionRetentionDays: parsedOrNull(MemoryConfig.RetentionDays, data.localSessionRetentionDays),
    gatewaySessionRetentionDays: parsedOrNull(MemoryConfig.RetentionDays, data.gatewaySessionRetentionDays),
    personalisationEnabled: boolOr(data.personalisationEnabled, MEMORY_CONFIG_DEFAULTS.personalisationEnabled),
    maxMemoriesPerUser: positiveIntOr(data.maxMemoriesPerUser, MEMORY_CONFIG_DEFAULTS.maxMemoriesPerUser),
    memoryRetentionDays: parsedOrNull(PositiveInt, data.memoryRetentionDays),
    autoExtractMemories: boolOr(data.autoExtractMemories, MEMORY_CONFIG_DEFAULTS.autoExtractMemories),
  }
}

export function isPackMemoryObject(rawData: unknown): rawData is Record<string, unknown> {
  return rawData !== null && typeof rawData === "object" && !Array.isArray(rawData)
}

function retentionDays(days: number): string {
  return days === 1 ? "1 day" : `${days} days`
}

export function packMemoryWarnings(rawData: unknown, current: MemoryConfig.Settings): string[] {
  if (!isPackMemoryObject(rawData)) return []
  const parsed = parsePackMemorySettings(rawData)
  const retention = parsed.gatewaySessionRetentionDays
  const retentionWarning =
    retention !== null && MemoryConfig.tightensGatewayRetention(current.gatewaySessionRetentionDays, retention)
      ? [
          `This pack turns on or shortens deletion of web app conversations. If you import it with overwrite, conversations not used for ${retentionDays(retention)} will be deleted for everyone within about an hour.`,
        ]
      : []
  const resetKeys = MemoryConfig.CONTEXT_GOVERNANCE_KEYS.filter((key) => !(key in rawData) && current[key] !== null)
  const resetWarning =
    resetKeys.length > 0
      ? [
          `This pack was exported before these context and sessions settings existed: ${resetKeys.join(", ")}. If you import it with overwrite, they will be reset to blank.`,
        ]
      : []
  return [...retentionWarning, ...resetWarning]
}

async function selectRow(tx: TenantExecutor, tenantId: string) {
  const [row] = await tx.select().from(memoryConfigTable).where(eq(memoryConfigTable.tenantId, tenantId)).limit(1)
  return row
}

async function writeMemoryRow(tx: TenantExecutor, tenantId: string, settings: MemoryConfig.Settings): Promise<void> {
  const columns = settingsToColumns(settings)
  await tx
    .insert(memoryConfigTable)
    .values({ tenantId, ...columns })
    .onConflictDoUpdate({ target: memoryConfigTable.tenantId, set: { ...columns, updatedAt: new Date() } })
}

function emptyResult(overrides: Partial<MemoryPackApplyResult>): MemoryPackApplyResult {
  return { created: 0, updated: 0, skipped: 0, errors: [], notes: [], ...overrides }
}

export async function applyPackMemoryConfig(
  tenantId: string,
  rawData: unknown,
  strategy: MemoryPackStrategy,
): Promise<MemoryPackApplied> {
  if (!isPackMemoryObject(rawData)) {
    return { result: emptyResult({ errors: ["Expected an object"] }), audit: null }
  }
  const parsed = parsePackMemorySettings(rawData)
  try {
    return await withTenantDbTransaction(tenantId, async (tx) => {
      const existing = await selectRow(tx, tenantId)
      if (existing && strategy === "skip") {
        return { result: emptyResult({ skipped: 1, notes: [EXISTING_SETTINGS_KEPT_NOTE] }), audit: null }
      }
      const modelUsable = parsed.compactionModel
        ? await isEnabledCatalogueModel(tx, tenantId, parsed.compactionModel)
        : true
      const settings = modelUsable ? parsed : { ...parsed, compactionModel: null }
      const before = existing ? rowToMemorySettings(existing) : MEMORY_CONFIG_DEFAULTS
      await writeMemoryRow(tx, tenantId, settings)
      const saved = await selectRow(tx, tenantId)
      const after = saved ? rowToMemorySettings(saved) : settings
      const notes = modelUsable ? [] : [MODEL_UNAVAILABLE_NOTE]
      const result = existing ? emptyResult({ updated: 1, notes }) : emptyResult({ created: 1, notes })
      return { result, audit: buildMemoryConfigAuditDetails(before, after) }
    })
  } catch (error) {
    logger.error("config pack context and sessions import failed", {
      tenantId,
      error: error,
    })
    return { result: emptyResult({ errors: [MEMORY_IMPORT_FAILED_MESSAGE] }), audit: null }
  }
}

export async function exportPackMemoryConfig(tenantId: string): Promise<MemoryConfig.Settings | undefined> {
  const row = await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
  return row ? rowToMemorySettings(row) : undefined
}
