import { access } from "node:fs/promises"
import { join } from "node:path"
import type { Sql } from "./run-migrations"
import { ensureDatabase, isAlreadyExistsError } from "./run-migrations"
import { bootLogger } from "./boot-logger"

export { ensureDatabase }

export type RunHiveMindMigrationsOptions = {
  migrationsDir: string
  logPrefix?: string
  failOnError?: boolean
}

export type RunHiveMindMigrationsResult = {
  pendingApplied: string[]
  skipped: string[]
  failed?: { migration: string; error: string }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function monorepoHiveMindMigrationsDir(appRoot: string): string {
  return join(appRoot, "../../ee/hivemind/migrations")
}

export async function findHiveMindMigrationsDir(appRoot: string): Promise<string | null> {
  const currentDir = monorepoHiveMindMigrationsDir(appRoot)
  if (await pathExists(currentDir)) {
    return currentDir
  }

  const bundledDir = join(appRoot, "hivemind-migrations")
  if (await pathExists(bundledDir)) {
    return bundledDir
  }

  return null
}

export async function resolveHiveMindMigrationsDir(appRoot: string): Promise<string> {
  const found = await findHiveMindMigrationsDir(appRoot)
  if (found) {
    return found
  }

  const currentDir = monorepoHiveMindMigrationsDir(appRoot)
  throw new Error(
    `HiveMind migrations not found. Expected ${currentDir} (or bundled hivemind-migrations). ` +
      "Run: HIVEMIND_DATABASE_URL=… bun run --cwd ee/hivemind migrate",
  )
}

async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises")
  try {
    return (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort()
  } catch {
    return []
  }
}

async function ensureHiveMindMigrationTable(client: Sql): Promise<void> {
  await client`
    CREATE TABLE IF NOT EXISTS _hivemind_wiki_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function runHiveMindMigrations(
  client: Sql,
  options: RunHiveMindMigrationsOptions,
): Promise<RunHiveMindMigrationsResult> {
  const logPrefix = options.logPrefix ?? "[hivemind-migrate]"
  const failOnError = options.failOnError ?? false

  await ensureHiveMindMigrationTable(client)

  const applied = new Set(
    (await client`SELECT id FROM _hivemind_wiki_migrations ORDER BY id`).map((row) => row.id as string),
  )

  const files = await listMigrationFiles(options.migrationsDir)
  const result: RunHiveMindMigrationsResult = { pendingApplied: [], skipped: [] }
  const pendingCount = files.filter((file) => !applied.has(file)).length

  if (files.length === 0) {
    bootLogger.warn("no HiveMind migration files found", { phase: logPrefix })
    if (failOnError) {
      throw new Error(`${logPrefix} No migration files found in ${options.migrationsDir}`)
    }
    return result
  }

  if (pendingCount > 0) {
    bootLogger.info("HiveMind migrations pending", { phase: logPrefix, pending: pendingCount })
  } else {
    bootLogger.info("HiveMind migrations up to date", { phase: logPrefix })
  }

  for (const file of files) {
    if (applied.has(file)) {
      result.skipped.push(file)
      continue
    }

    const { readFile } = await import("node:fs/promises")
    const content = await readFile(join(options.migrationsDir, file), "utf-8")
    bootLogger.info("applying HiveMind migration", { phase: logPrefix, migration: file })

    try {
      await client.begin(async (tx) => {
        await tx.unsafe(content)
        await tx`INSERT INTO _hivemind_wiki_migrations (id) VALUES (${file})`
      })
      bootLogger.info("HiveMind migration applied", { phase: logPrefix, migration: file })
      result.pendingApplied.push(file)
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        await client`INSERT INTO _hivemind_wiki_migrations (id) VALUES (${file}) ON CONFLICT (id) DO NOTHING`
        bootLogger.info("HiveMind migration already applied (tracked)", { phase: logPrefix, migration: file })
        result.skipped.push(file)
        continue
      }

      const failureMessage = errorMessage(err)
      bootLogger.error("HiveMind migration failed", { phase: logPrefix, migration: file, error: err })
      result.failed = { migration: file, error: failureMessage }
      if (failOnError) {
        throw new Error(`HiveMind migration failed: ${file}: ${failureMessage}`)
      }
      break
    }
  }

  return result
}
