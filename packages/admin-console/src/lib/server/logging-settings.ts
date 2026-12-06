import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { loggingSettingsTable, tenantTable } from "#schema"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof loggingSettingsTable.$inferSelect

export type SavedLoggingSettings = {
  readonly before: LoggingSettings.View
  readonly after: LoggingSettings.View
}

function storedSetting(row: SettingsRow): LoggingSettings.Setting | undefined {
  const debugUntil = row.debugUntil ? { debugUntil: row.debugUntil.toISOString() } : {}
  const parsed = LoggingSettings.Setting.safeParse({ level: row.level, components: row.components, ...debugUntil })
  return parsed.success ? parsed.data : undefined
}

export function viewFromRow(row: SettingsRow | undefined): LoggingSettings.View {
  if (!row) return LoggingSettings.UNCONFIGURED
  const setting = storedSetting(row)
  if (!setting) return LoggingSettings.UNCONFIGURED
  return {
    level: setting.level,
    components: LoggingSettings.normalisedComponents(setting.components),
    debugUntil: setting.debugUntil ?? null,
    updatedAt: row.updatedAt.toISOString(),
  }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow | undefined> {
  const [row] = await tx.select().from(loggingSettingsTable).where(eq(loggingSettingsTable.tenantId, tenantId)).limit(1)
  return row
}

async function readRow(tenantId: string): Promise<SettingsRow | undefined> {
  return withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
}

export async function loadLoggingSettings(tenantId: string): Promise<LoggingSettings.View> {
  return viewFromRow(await readRow(tenantId))
}

async function writeSetting(
  tx: TenantExecutor,
  tenantId: string,
  setting: LoggingSettings.Setting,
  updatedBy: string | null,
): Promise<void> {
  const values = {
    level: setting.level,
    components: LoggingSettings.normalisedComponents(setting.components),
    debugUntil: setting.debugUntil === undefined ? null : new Date(setting.debugUntil),
    updatedBy,
  }
  await tx
    .insert(loggingSettingsTable)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({ target: loggingSettingsTable.tenantId, set: { ...values, updatedAt: new Date() } })
}

export async function saveLoggingSettings(
  tenantId: string,
  update: LoggingSettings.Update,
  updatedBy: string | null,
): Promise<SavedLoggingSettings> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    if (update.level === null) {
      await tx.delete(loggingSettingsTable).where(eq(loggingSettingsTable.tenantId, tenantId))
    } else {
      await writeSetting(
        tx,
        tenantId,
        { level: update.level, components: update.components, debugUntil: update.debugUntil },
        updatedBy,
      )
    }
    await tx
      .update(tenantTable)
      .set({ updatedAt: sql`now()` })
      .where(eq(tenantTable.id, tenantId))
    const saved = update.level === null ? undefined : await selectRow(tx, tenantId)
    if (update.level !== null && !saved) throw new Error("Logging settings were not saved")
    return { before: viewFromRow(existing), after: viewFromRow(saved) }
  })
}

async function deliveredSetting(tenantId: string): Promise<LoggingSettings.Setting | undefined> {
  const row = await readRow(tenantId)
  if (!row) return undefined
  const setting = storedSetting(row)
  if (!setting) logger.warn("stored logging settings are not valid; no log level is delivered", { tenantId })
  return setting
}

export async function loadAgentLogging(tenantId: string): Promise<LoggingSettings.Managed | undefined> {
  const setting = await deliveredSetting(tenantId)
  return setting ? LoggingSettings.managedFor(setting) : undefined
}

export async function loadGatewayLogging(tenantId: string): Promise<LoggingSettings.LevelOnly | undefined> {
  const setting = await deliveredSetting(tenantId)
  return setting ? LoggingSettings.gatewayFor(setting) : undefined
}

export async function loadWebuiLogging(tenantId: string): Promise<LoggingSettings.LevelOnly | undefined> {
  const setting = await deliveredSetting(tenantId)
  return setting ? LoggingSettings.webuiFor(setting) : undefined
}
