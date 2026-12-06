import { randomUUID } from "node:crypto"
import { readdir } from "node:fs/promises"
import { now } from "@vindcom/admin-console-core/clock"
import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, asc, gte, lt } from "drizzle-orm"
import { db } from "#db"
import { consoleInstanceTable } from "#schema"
import { resolveMigrationsDir } from "../../../scripts/run-migrations"
import { logger } from "./server-logger"

export const CONSOLE_INSTANCE_HEARTBEAT_MS = 5 * 60 * 1000
export const CONSOLE_INSTANCE_RECENT_MS = 15 * 60 * 1000
export const CONSOLE_INSTANCE_RETENTION_MS = 24 * 60 * 60 * 1000

const MIGRATION_NUMBER = /^(\d{4,6})_[a-z0-9_]+\.sql$/
const INSTANCE_ID = `console-${randomUUID()}`

const state: { intervalId: ReturnType<typeof setInterval> | null; schemaVersion: number | null } = {
  intervalId: null,
  schemaVersion: null,
}

export type ReportedConsoleInstance = {
  readonly instanceId: string
  readonly schemaVersion: number
  readonly lastSeenAt: Date
}

export function consoleInstanceId(): string {
  return INSTANCE_ID
}

export function highestMigrationNumber(files: readonly string[]): number | null {
  const numbers = files.flatMap((file) => {
    const match = MIGRATION_NUMBER.exec(file)
    return match?.[1] ? [Number(match[1])] : []
  })
  return numbers.length === 0 ? null : Math.max(...numbers)
}

export async function bundledSchemaVersion(appRoot: string = process.cwd()): Promise<number | null> {
  return highestMigrationNumber(await readdir(resolveMigrationsDir(appRoot)))
}

export async function reportConsoleInstance(instanceId: string, schemaVersion: number): Promise<void> {
  await db()
    .insert(consoleInstanceTable)
    .values({ instanceId, schemaVersion, startedAt: sqlNow(), lastSeenAt: sqlNow() })
    .onConflictDoUpdate({
      target: consoleInstanceTable.instanceId,
      set: { schemaVersion, lastSeenAt: sqlNow() },
    })
}

export async function pruneConsoleInstances(retentionMs: number = CONSOLE_INSTANCE_RETENTION_MS): Promise<void> {
  await db()
    .delete(consoleInstanceTable)
    .where(lt(consoleInstanceTable.lastSeenAt, new Date(now().getTime() - retentionMs)))
}

export async function consoleInstancesBelow(
  schemaVersion: number,
  recentMs: number = CONSOLE_INSTANCE_RECENT_MS,
): Promise<readonly ReportedConsoleInstance[]> {
  return db()
    .select({
      instanceId: consoleInstanceTable.instanceId,
      schemaVersion: consoleInstanceTable.schemaVersion,
      lastSeenAt: consoleInstanceTable.lastSeenAt,
    })
    .from(consoleInstanceTable)
    .where(
      and(
        lt(consoleInstanceTable.schemaVersion, schemaVersion),
        gte(consoleInstanceTable.lastSeenAt, new Date(now().getTime() - recentMs)),
      ),
    )
    .orderBy(asc(consoleInstanceTable.schemaVersion))
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

async function heartbeat(): Promise<void> {
  try {
    const schemaVersion = state.schemaVersion ?? (await bundledSchemaVersion())
    if (schemaVersion === null) {
      logger.error("console instance schema version is unknown; no migrations were found", {})
      return
    }
    state.schemaVersion = schemaVersion
    await reportConsoleInstance(INSTANCE_ID, schemaVersion)
    await pruneConsoleInstances()
  } catch (error) {
    logger.error("console instance report failed", { errorName: errorNameOf(error) })
  }
}

export function startConsoleInstanceHeartbeat(): void {
  if (state.intervalId) return
  void heartbeat()
  state.intervalId = setInterval(() => void heartbeat(), CONSOLE_INSTANCE_HEARTBEAT_MS)
}
