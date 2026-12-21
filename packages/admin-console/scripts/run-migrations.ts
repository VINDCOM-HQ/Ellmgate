import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import type { Sql as PostgresSql } from "postgres"
import { bootLogger } from "./boot-logger"

export type Sql = PostgresSql

const ALREADY_EXISTS_CODES: ReadonlySet<string> = new Set(["42P07", "42701", "42710"])

export const PGVECTOR_UNAVAILABLE_HINT =
  "PostgreSQL pgvector extension is not available. Use image pgvector/pgvector:pg17 (or enable vector on your managed Postgres)."

export function resolveMigrationsDir(appRoot: string): string {
  return join(appRoot, "migrations")
}

export function parseMigrationStatements(content: string): string[] {
  return content
    .split("--> statement-breakpoint")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
}

export function isAlreadyExistsError(err: unknown): boolean {
  return causeChainCodes(err).some((code) => ALREADY_EXISTS_CODES.has(code))
}

export function isPgvectorUnavailableError(err: unknown): boolean {
  const message = errorMessage(err).toLowerCase()
  return (
    message.includes("control file") ||
    message.includes('extension "vector"') ||
    message.includes("extension vector") ||
    message.includes("pgvector") ||
    message.includes('type "vector" does not exist') ||
    message.includes("type vector does not exist") ||
    message.includes('access method "hnsw"') ||
    message.includes("access method hnsw") ||
    message.includes("vector_cosine_ops") ||
    message.includes("vector_l2_ops") ||
    message.includes("vector_ip_ops")
  )
}

export function migrationRequiresPgvector(content: string): boolean {
  const sql = content.toLowerCase()
  return (
    /create\s+extension[^;]*\bvector\b/.test(sql) ||
    /\bvector\s*\(/.test(sql) ||
    /\bvector\s*[,)]/.test(sql) ||
    /vector_(?:cosine|l2|ip)_ops/.test(sql) ||
    /using\s+hnsw\b/.test(sql)
  )
}

export function formatPgvectorUnavailableError(err: unknown): string {
  return `${PGVECTOR_UNAVAILABLE_HINT} (${errorMessage(err)})`
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export const MIN_POSTGRES_MAJOR_VERSION = 15

export function unsupportedPostgresMessage(versionNum: number, version: string): string | null {
  if (Number.isFinite(versionNum) && versionNum >= MIN_POSTGRES_MAJOR_VERSION * 10000) return null
  const found = version.trim().length > 0 ? version.trim() : String(versionNum)
  return `Ellmgate requires PostgreSQL ${MIN_POSTGRES_MAJOR_VERSION} or later (found ${found}). Upgrade the database server before starting the admin console.`
}

export async function assertSupportedPostgres(client: Sql): Promise<void> {
  const [row] =
    await client`SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS version`
  const message = unsupportedPostgresMessage(Number(row?.num), String(row?.version ?? ""))
  if (message) throw new Error(message)
}

export async function ensureDatabase(databaseUrl: string): Promise<void> {
  const parsed = new URL(databaseUrl)
  const dbName = parsed.pathname.slice(1)
  if (!dbName) {
    return
  }

  parsed.pathname = "/postgres"
  const admin = postgres(parsed.toString(), { max: 1, ...postgresTlsOptions(parsed.toString()) })
  try {
    const result = await admin`SELECT 1 FROM pg_database WHERE datname = ${dbName}`
    if (result.length === 0) {
      bootLogger.info("startup: database not found, creating", { database: dbName })
      await admin.unsafe(`CREATE DATABASE "${dbName}"`)
      bootLogger.info("startup: database created", { database: dbName })
    }
  } finally {
    await admin.end()
  }
}

export async function ensurePgvectorAvailable(client: Sql): Promise<boolean> {
  try {
    await client.unsafe("CREATE EXTENSION IF NOT EXISTS vector")
  } catch (err) {
    if (isPgvectorUnavailableError(err)) {
      return false
    }
    throw err
  }

  const installed = await client`SELECT 1 FROM pg_extension WHERE extname = 'vector'`
  return installed.length > 0
}

export type MigrationChainName = "community" | "enterprise"

export type MigrationChain = {
  readonly name: MigrationChainName
  readonly dir: string
}

export type MigrationLogger = {
  readonly info: (message: string, context?: Record<string, unknown>) => void
  readonly warn: (message: string, context?: Record<string, unknown>) => void
  readonly error: (message: string, context?: Record<string, unknown>) => void
}

export type RunMigrationChainsOptions = {
  logPrefix?: string
  ensurePgvector?: boolean
  deferPgvectorOnProbeError?: boolean
  logger?: MigrationLogger
}

export type RunMigrationsOptions = RunMigrationChainsOptions & {
  migrationsDir: string
}

export type RunMigrationsResult = {
  readonly pendingApplied: readonly string[]
  readonly deferred: readonly string[]
}

export type LoadedChain = {
  readonly chain: MigrationChain
  readonly files: readonly string[]
  readonly pgvectorRequired?: ReadonlySet<string>
}

export type PlannedMigration = {
  readonly chain: MigrationChainName
  readonly name: string
  readonly path: string
  readonly requiresPgvector: boolean
}

const CHAIN_ORDER: readonly MigrationChainName[] = ["community", "enterprise"]

export const PGVECTOR_REQUIRED_MANIFEST = "pgvector-required.json"

export const RENAMED_MIGRATIONS: ReadonlySet<string> = new Set(["0133_retired_v05_schema"])

function migrationName(file: string): string {
  return file.replace(/\.sql$/, "")
}

export function migrationNumber(name: string): string {
  const separator = name.indexOf("_")
  return separator === -1 ? name : name.slice(0, separator)
}

export function withRenamedMigrations(
  recorded: ReadonlySet<string>,
  renamed: ReadonlySet<string> = RENAMED_MIGRATIONS,
): ReadonlySet<string> {
  const recordedNumbers = new Set([...recorded].map(migrationNumber))
  const satisfied = [...renamed].filter((name) => !recorded.has(name) && recordedNumbers.has(migrationNumber(name)))
  return new Set([...recorded, ...satisfied])
}

function parsePgvectorManifest(raw: string, path: string): ReadonlySet<string> {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed) || !parsed.every((entry): entry is string => typeof entry === "string")) {
    throw new Error(`${path} must be a JSON array of migration names`)
  }
  return new Set(parsed)
}

async function readPgvectorManifest(dir: string): Promise<ReadonlySet<string>> {
  const path = join(dir, PGVECTOR_REQUIRED_MANIFEST)
  let raw: string
  try {
    raw = await readFile(path, "utf-8")
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ENOENT") return new Set()
    throw new Error(`Migration manifest is unreadable at ${path}`, { cause: error })
  }
  return parsePgvectorManifest(raw, path)
}

async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
  try {
    return (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort()
  } catch (error) {
    throw new Error(`Migration files are unavailable at ${migrationsDir}`, { cause: error })
  }
}

export async function loadChainFiles(chains: readonly MigrationChain[]): Promise<LoadedChain[]> {
  return Promise.all(
    chains.map(async (chain) => ({
      chain,
      files: await listMigrationFiles(chain.dir),
      pgvectorRequired: await readPgvectorManifest(chain.dir),
    })),
  )
}

export function assertChainsDisjoint(chains: readonly { name: string; files: readonly string[] }[]): void {
  const owners = new Map<string, readonly string[]>()
  for (const chain of chains) {
    for (const file of new Set(chain.files.map(migrationName))) {
      owners.set(file, [...(owners.get(file) ?? []), chain.name])
    }
  }
  const collisions = [...owners].filter(([, names]) => names.length > 1)
  if (collisions.length === 0) return
  throw new Error(
    collisions.map(([file, names]) => `Migration "${file}" is in more than one chain: ${names.join(", ")}`).join("; "),
  )
}

function chainRank(name: MigrationChainName): number {
  return CHAIN_ORDER.indexOf(name)
}

export function planMigrationChains(
  loaded: readonly LoadedChain[],
  applied: ReadonlySet<string>,
): readonly PlannedMigration[] {
  assertChainsDisjoint(loaded.map((entry) => ({ name: entry.chain.name, files: entry.files })))
  const tracked = withRenamedMigrations(applied)
  return [...loaded]
    .sort((a, b) => chainRank(a.chain.name) - chainRank(b.chain.name))
    .flatMap((entry) =>
      entry.files.map((file) => ({
        chain: entry.chain.name,
        name: migrationName(file),
        path: join(entry.chain.dir, file),
        requiresPgvector: entry.pgvectorRequired?.has(migrationName(file)) ?? false,
      })),
    )
    .filter((migration) => !tracked.has(migration.name))
}

type RunContext = {
  readonly client: Sql
  readonly logger: MigrationLogger
  readonly phase: string
  readonly pgvectorAvailable: boolean
}

type PendingOutcome = "applied" | "deferred"

const MIGRATION_LOCK_KEY = 7_340_211_905

async function probePgvector(client: Sql, options: RunMigrationChainsOptions): Promise<boolean> {
  if (!(options.ensurePgvector ?? true)) return true
  try {
    return await ensurePgvectorAvailable(client)
  } catch (err) {
    if (options.deferPgvectorOnProbeError) return false
    throw err
  }
}

async function ensureLedger(client: Sql): Promise<ReadonlySet<string>> {
  await client`
    CREATE TABLE IF NOT EXISTS "__migrations" (
      "id" serial PRIMARY KEY,
      "name" varchar(255) NOT NULL UNIQUE,
      "applied_at" timestamp with time zone NOT NULL DEFAULT now()
    )
  `
  const rows = await client`SELECT "name" FROM "__migrations" ORDER BY "id"`
  return new Set(rows.map((row) => String(row.name)))
}

function migrationContext(context: RunContext, migration: PlannedMigration): Record<string, unknown> {
  return { phase: context.phase, chain: migration.chain, migration: migration.name }
}

function causeChainCodes(err: unknown): string[] {
  const codes: string[] = []
  let current: unknown = err
  while (current && typeof current === "object") {
    const code = Reflect.get(current, "code")
    if (typeof code === "string") codes.push(code)
    current = Reflect.get(current, "cause")
  }
  return codes
}

const DEADLOCK_DETECTED = "40P01"
const STATEMENT_ATTEMPTS = 3

function isDeadlock(err: unknown): boolean {
  return causeChainCodes(err).includes(DEADLOCK_DETECTED)
}

async function runStatement(context: RunContext, migration: PlannedMigration, statement: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await context.client.unsafe(statement)
      return
    } catch (err) {
      if (!isDeadlock(err) || attempt >= STATEMENT_ATTEMPTS) throw err
      context.logger.warn("migration statement chosen as deadlock victim; retrying", {
        ...migrationContext(context, migration),
        attempt,
      })
    }
  }
}

async function applyStatements(context: RunContext, migration: PlannedMigration, content: string): Promise<void> {
  const statements = parseMigrationStatements(content)
  context.logger.info("applying migration", { ...migrationContext(context, migration), statements: statements.length })
  try {
    for (const statement of statements) await runStatement(context, migration, statement)
    await context.client`INSERT INTO "__migrations" ("name") VALUES (${migration.name})`
  } catch (err) {
    context.logger.error("migration failed", { ...migrationContext(context, migration), error: err })
    throw new Error(`Migration failed: ${migration.name}: ${errorMessage(err)}`, { cause: err })
  }
}

async function applyPending(context: RunContext, migration: PlannedMigration): Promise<PendingOutcome> {
  const content = await readFile(migration.path, "utf-8")
  if (!context.pgvectorAvailable && (migration.requiresPgvector || migrationRequiresPgvector(content))) {
    context.logger.warn("migration deferred (requires pgvector)", migrationContext(context, migration))
    return "deferred"
  }
  await applyStatements(context, migration, content)
  context.logger.info("migration applied", migrationContext(context, migration))
  return "applied"
}

async function runPendingPhase(
  context: RunContext,
  pending: readonly PlannedMigration[],
): Promise<RunMigrationsResult> {
  context.logger.info(pending.length > 0 ? "migrations pending" : "database migrations up to date", {
    phase: context.phase,
    pending: pending.length,
  })
  const pendingApplied: string[] = []
  const deferred: string[] = []
  for (const migration of pending) {
    const outcome = await applyPending(context, migration)
    if (outcome === "deferred") deferred.push(migration.name)
    if (outcome === "applied") pendingApplied.push(migration.name)
  }
  return { pendingApplied, deferred }
}

async function runLocked(
  client: Sql,
  loaded: readonly LoadedChain[],
  options: RunMigrationChainsOptions,
): Promise<RunMigrationsResult> {
  const logger = options.logger ?? bootLogger
  const phase = options.logPrefix ?? "[migrate]"
  await assertSupportedPostgres(client)
  const pgvectorAvailable = await probePgvector(client, options)
  if (!pgvectorAvailable) {
    logger.warn(`${PGVECTOR_UNAVAILABLE_HINT} Migrations that need it are deferred until it is installed.`, {
      phase,
    })
  }

  const applied = await ensureLedger(client)
  const pending = planMigrationChains(loaded, applied)
  const context: RunContext = { client, logger, phase, pgvectorAvailable }
  logger.info("migration status", {
    phase,
    chains: loaded.map((entry) => entry.chain.name),
    files: loaded.reduce((total, entry) => total + entry.files.length, 0),
    tracked: applied.size,
    pending: pending.length,
  })

  return runPendingPhase(context, pending)
}

export async function runMigrationChains(
  client: Sql,
  chains: readonly MigrationChain[],
  options: RunMigrationChainsOptions = {},
): Promise<RunMigrationsResult> {
  const loaded = await loadChainFiles(chains)
  assertChainsDisjoint(loaded.map((entry) => ({ name: entry.chain.name, files: entry.files })))
  const reserved = await client.reserve()
  try {
    await reserved`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`
    try {
      return await runLocked(reserved, loaded, options)
    } finally {
      await reserved`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`
    }
  } finally {
    reserved.release()
  }
}

export async function runMigrations(client: Sql, options: RunMigrationsOptions): Promise<RunMigrationsResult> {
  const { migrationsDir, ...chainOptions } = options
  const chain: MigrationChain = { name: "community", dir: migrationsDir }
  return runMigrationChains(client, [chain], chainOptions)
}
