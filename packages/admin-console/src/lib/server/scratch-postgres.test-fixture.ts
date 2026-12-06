import { randomBytes } from "node:crypto"
import { copyFile, readdir } from "node:fs/promises"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import postgres from "postgres"
import { findEnterpriseConsoleMigrationsDir } from "../../../scripts/enterprise-console-migrations"
import { runMigrationChains, runMigrations, type MigrationChain } from "../../../scripts/run-migrations"

const APP_ROOT = fileURLToPath(new URL("../../..", import.meta.url))
const MIGRATIONS_DIR = fileURLToPath(new URL("../../../migrations", import.meta.url))
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"])

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function databaseUrl(name: string): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

export async function scratchPostgresAvailable(): Promise<boolean> {
  const url = configuredUrl()
  if (!url || !/test/i.test(url.pathname) || !LOCAL_HOSTS.has(url.hostname)) return false
  const probe = postgres(databaseUrl("postgres"), { max: 1, connect_timeout: 3, onnotice: () => {} })
  try {
    await probe`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await probe.end()
  }
}

export type ScratchMigrationChains = "community" | "all"

export type ScratchMigrateOptions = {
  readonly chains?: ScratchMigrationChains
}

export type ScratchDatabase = {
  readonly url: string
  readonly sql: postgres.Sql
  readonly migrate: (options?: ScratchMigrateOptions) => Promise<void>
  readonly drop: () => Promise<void>
}

export function scratchDatabaseName(label: string): string {
  return `admin_console_test_${label}_${randomBytes(6).toString("hex")}`
}

export async function stageMigrations(
  includeMigration: (file: string) => boolean,
  copy: (from: string, to: string) => Promise<void> = copyFile,
  sourceDir: string = MIGRATIONS_DIR,
): Promise<ScratchDir> {
  const staged = await createScratchDir("ellmgate-scratch-migrations")
  try {
    for (const file of await readdir(sourceDir)) {
      if (file.endsWith(".sql") && includeMigration(file)) {
        await copy(join(sourceDir, file), join(staged.path, file))
      }
    }
    return staged
  } catch (error) {
    await removeScratchDir(staged)
    throw error
  }
}

export async function stageEnterpriseMigrations(includeMigration: (file: string) => boolean): Promise<ScratchDir> {
  const enterpriseDir = await findEnterpriseConsoleMigrationsDir(APP_ROOT)
  if (!enterpriseDir) throw new Error("The Enterprise console migration chain is not part of this tree")
  return stageMigrations(includeMigration, copyFile, enterpriseDir)
}

export async function createScratchDatabase(
  name: string,
  includeMigration: (file: string) => boolean,
): Promise<ScratchDatabase> {
  const admin = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.end()
  }
  const stagedScratch = await stageMigrations(includeMigration)
  const staged = stagedScratch.path
  const url = databaseUrl(name)
  const previousDatabaseUrl = process.env.DATABASE_URL
  const sql = postgres(url, { max: 2, onnotice: () => {} })
  const stagedEnterprise: ScratchDir[] = []
  const migrate = async (options: ScratchMigrateOptions = {}) => {
    if ((options.chains ?? "community") === "community") {
      await runMigrations(sql, { migrationsDir: staged, logPrefix: "[test]" })
      return
    }
    const enterprise = await stageEnterpriseMigrations(includeMigration)
    stagedEnterprise.push(enterprise)
    const chains: MigrationChain[] = [
      { name: "community", dir: staged },
      { name: "enterprise", dir: enterprise.path },
    ]
    await runMigrationChains(sql, chains, { logPrefix: "[test]" })
  }
  const drop = async () => {
    await sql.end()
    const dropper = postgres(databaseUrl("postgres"), { max: 1, onnotice: () => {} })
    if (previousDatabaseUrl === undefined) Reflect.deleteProperty(process.env, "DATABASE_URL")
    else process.env.DATABASE_URL = previousDatabaseUrl
    try {
      await dropper.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
    } finally {
      await dropper.end()
    }
    await removeScratchDir(stagedScratch)
    for (const enterprise of stagedEnterprise) await removeScratchDir(enterprise)
  }
  return { url, sql, migrate, drop }
}
