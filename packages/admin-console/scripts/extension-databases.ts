import { access, readdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Sql } from "./run-migrations"
import { isAlreadyExistsError } from "./run-migrations"
import { bootLogger } from "./boot-logger"

export const EXTENSION_DATABASES_MANIFEST = "extension-databases.json"

const EDITIONS_FILE = "editions.json"
const ENTERPRISE_CONSOLE_PACKAGE = "admin-console-enterprise"

const NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
const ENV_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/
const LEDGER_PATTERN = /^_[a-z][a-z0-9_]{0,62}$/
const LABEL_PATTERN = /^[A-Za-z][A-Za-z0-9 ]{0,63}$/
const RELATIVE_DIR_PATTERN = /^(?:\.\.\/)?[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/

export type ExtensionDatabase = {
  readonly name: string
  readonly label: string
  readonly urlEnv: string
  readonly ledgerTable: string
  readonly migrationsDir: string
}

export type ExtensionDatabaseEntry = Omit<ExtensionDatabase, "migrationsDir"> & {
  readonly migrationsDirs: readonly string[]
}

export type RunExtensionMigrationsOptions = {
  readonly logPrefix?: string
  readonly failOnError?: boolean
}

export type RunExtensionMigrationsResult = {
  pendingApplied: string[]
  skipped: string[]
  failed?: { migration: string; error: string }
}

export class ExtensionDatabasesManifestInvalid extends Error {
  constructor(path: string, reason: string) {
    super(`extension database manifest ${path} is invalid: ${reason}`)
    this.name = "ExtensionDatabasesManifestInvalid"
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function monorepoManifest(appRoot: string): Promise<string | null> {
  const repoRoot = join(appRoot, "..", "..")
  if (!(await pathExists(join(repoRoot, EDITIONS_FILE)))) return null
  const { loadEditions } = await import("../../../scripts/community/editions")
  return join(repoRoot, loadEditions(repoRoot).enterpriseRoot, ENTERPRISE_CONSOLE_PACKAGE, EXTENSION_DATABASES_MANIFEST)
}

async function manifestCandidates(appRoot: string): Promise<readonly string[]> {
  const monorepo = await monorepoManifest(appRoot)
  const bundled = join(appRoot, EXTENSION_DATABASES_MANIFEST)
  return monorepo === null ? [bundled] : [monorepo, bundled]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function matching(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value)
}

function parseEntry(path: string, raw: unknown): ExtensionDatabaseEntry {
  if (!isRecord(raw)) throw new ExtensionDatabasesManifestInvalid(path, "an entry is not an object")
  const { name, label, urlEnv, ledgerTable, migrationsDirs } = raw
  if (!matching(name, NAME_PATTERN)) throw new ExtensionDatabasesManifestInvalid(path, "name")
  if (!matching(label, LABEL_PATTERN)) throw new ExtensionDatabasesManifestInvalid(path, `label of ${name}`)
  if (!matching(urlEnv, ENV_PATTERN)) throw new ExtensionDatabasesManifestInvalid(path, `urlEnv of ${name}`)
  if (!matching(ledgerTable, LEDGER_PATTERN))
    throw new ExtensionDatabasesManifestInvalid(path, `ledgerTable of ${name}`)
  if (!Array.isArray(migrationsDirs) || migrationsDirs.length === 0) {
    throw new ExtensionDatabasesManifestInvalid(path, `migrationsDirs of ${name}`)
  }
  const dirs = migrationsDirs.filter((dir): dir is string => matching(dir, RELATIVE_DIR_PATTERN))
  if (dirs.length !== migrationsDirs.length)
    throw new ExtensionDatabasesManifestInvalid(path, `migrationsDirs of ${name}`)
  return { name, label, urlEnv, ledgerTable, migrationsDirs: dirs }
}

export function parseExtensionDatabasesManifest(path: string, text: string): readonly ExtensionDatabaseEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ExtensionDatabasesManifestInvalid(path, "not JSON")
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.databases)) {
    throw new ExtensionDatabasesManifestInvalid(path, "no databases list")
  }
  const entries = parsed.databases.map((entry) => parseEntry(path, entry))
  const names = new Set(entries.map((entry) => entry.name))
  if (names.size !== entries.length) throw new ExtensionDatabasesManifestInvalid(path, "duplicate name")
  return entries
}

async function firstExistingDir(base: string, dirs: readonly string[]): Promise<string | null> {
  for (const dir of dirs) {
    const candidate = join(base, dir)
    if (await pathExists(candidate)) return candidate
  }
  return null
}

export async function findExtensionDatabases(appRoot: string): Promise<readonly ExtensionDatabase[]> {
  for (const manifest of await manifestCandidates(appRoot)) {
    if (!(await pathExists(manifest))) continue
    const entries = parseExtensionDatabasesManifest(manifest, await readFile(manifest, "utf8"))
    const resolved = await Promise.all(
      entries.map(async (entry) => {
        const migrationsDir = await firstExistingDir(dirname(manifest), entry.migrationsDirs)
        if (migrationsDir === null) return null
        const { migrationsDirs: _dirs, ...rest } = entry
        return { ...rest, migrationsDir }
      }),
    )
    return resolved.filter((entry): entry is ExtensionDatabase => entry !== null)
  }
  return []
}

export function configuredExtensionDatabases(
  databases: readonly ExtensionDatabase[],
  env: Readonly<Record<string, string | undefined>>,
): readonly { readonly database: ExtensionDatabase; readonly url: string }[] {
  return databases.flatMap((database) => {
    const url = env[database.urlEnv]
    return url ? [{ database, url }] : []
  })
}

async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
  try {
    return (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort()
  } catch {
    return []
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function runExtensionDatabaseMigrations(
  client: Sql,
  database: ExtensionDatabase,
  options: RunExtensionMigrationsOptions = {},
): Promise<RunExtensionMigrationsResult> {
  if (!LEDGER_PATTERN.test(database.ledgerTable)) throw new Error("invalid migration ledger table name")
  const logPrefix = options.logPrefix ?? `[${database.name}-migrate]`
  const failOnError = options.failOnError ?? false
  const ledger = client(database.ledgerTable)

  await client`
    CREATE TABLE IF NOT EXISTS ${ledger} (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `

  const applied = new Set((await client`SELECT id FROM ${ledger} ORDER BY id`).map((row) => row.id as string))
  const files = await listMigrationFiles(database.migrationsDir)
  const result: RunExtensionMigrationsResult = { pendingApplied: [], skipped: [] }
  const pendingCount = files.filter((file) => !applied.has(file)).length

  if (files.length === 0) {
    bootLogger.warn(`no ${database.label} migration files found`, { phase: logPrefix })
    if (failOnError) throw new Error(`${logPrefix} No migration files found in ${database.migrationsDir}`)
    return result
  }

  if (pendingCount > 0) {
    bootLogger.info(`${database.label} migrations pending`, { phase: logPrefix, pending: pendingCount })
  } else {
    bootLogger.info(`${database.label} migrations up to date`, { phase: logPrefix })
  }

  for (const file of files) {
    if (applied.has(file)) {
      result.skipped.push(file)
      continue
    }

    const content = await readFile(join(database.migrationsDir, file), "utf-8")
    bootLogger.info(`applying ${database.label} migration`, { phase: logPrefix, migration: file })

    try {
      await client.begin(async (tx) => {
        await tx.unsafe(content)
        await tx`INSERT INTO ${tx(database.ledgerTable)} (id) VALUES (${file})`
      })
      bootLogger.info(`${database.label} migration applied`, { phase: logPrefix, migration: file })
      result.pendingApplied.push(file)
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        await client`INSERT INTO ${ledger} (id) VALUES (${file}) ON CONFLICT (id) DO NOTHING`
        bootLogger.info(`${database.label} migration already applied (tracked)`, { phase: logPrefix, migration: file })
        result.skipped.push(file)
        continue
      }

      const failureMessage = errorMessage(err)
      bootLogger.error(`${database.label} migration failed`, { phase: logPrefix, migration: file, error: err })
      result.failed = { migration: file, error: failureMessage }
      if (failOnError) throw new Error(`${database.label} migration failed: ${file}: ${failureMessage}`)
      break
    }
  }

  return result
}
