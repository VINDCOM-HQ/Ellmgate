import type { SQL } from "bun"
import { join } from "node:path"
import { adminUrlFor, withAdmin } from "./admin"
import { type DatabaseTarget, databaseTarget, parseEnvFile, sqlIdentifier, sqlLiteral } from "./config"
import { loadLocalDbHooks } from "./hooks"

const ROOT = join(import.meta.dir, "..", "..")
const CONSOLE_ENV = join(ROOT, "packages", "admin-console", ".env")
const GATEWAY_ENV = join(ROOT, "packages", "gateway", ".env")
const recreate = process.argv.includes("--recreate")

async function readEnv(path: string): Promise<Record<string, string>> {
  const file = Bun.file(path)
  return (await file.exists()) ? parseEnvFile(await file.text()) : {}
}

async function ensureRole(sql: SQL, target: DatabaseTarget): Promise<void> {
  const role = sqlIdentifier(target.role)
  const [existing] = await sql`SELECT 1 FROM pg_roles WHERE rolname = ${target.role}`
  if (!existing) await sql.unsafe(`CREATE ROLE ${role} LOGIN`)
  await sql.unsafe(
    `ALTER ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${sqlLiteral(target.password)}`,
  )
}

async function ensureDatabase(sql: SQL, target: DatabaseTarget): Promise<void> {
  const database = sqlIdentifier(target.database)
  const role = sqlIdentifier(target.role)
  if (recreate) await sql.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
  const [existing] = await sql`
    SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = ${target.database}
  `
  if (!existing) {
    await sql.unsafe(`CREATE DATABASE ${database} OWNER ${role}`)
    process.stdout.write(`  created ${target.database} owned by ${target.role}\n`)
    return
  }
  if (existing.owner !== target.role) {
    throw new Error(
      `${target.database} already exists but is owned by ${existing.owner}; rerun with --recreate to wipe and recreate it owned by ${target.role}`,
    )
  }
  process.stdout.write(`  ${target.database} already exists and is owned by ${target.role}\n`)
}

async function enablePgvector(adminUrl: string, database: string): Promise<void> {
  try {
    await withAdmin(adminUrlFor(adminUrl, database), (sql) => sql.unsafe("CREATE EXTENSION IF NOT EXISTS vector"))
    process.stdout.write(`  pgvector enabled in ${database}\n`)
  } catch {
    process.stdout.write(`  pgvector is not installed on this PostgreSQL server; migrations that need it stay deferred until it is\n`)
  }
}

async function main(): Promise<void> {
  const consoleEnv = await readEnv(CONSOLE_ENV)
  const gatewayEnv = await readEnv(GATEWAY_ENV)
  const adminUrl = process.env.POSTGRES_ADMIN_URL || consoleEnv.POSTGRES_ADMIN_URL
  if (!adminUrl) {
    throw new Error(
      "POSTGRES_ADMIN_URL is not set: add a superuser connection URL to packages/admin-console/.env or the environment",
    )
  }
  const consoleTarget = databaseTarget("DATABASE_URL (packages/admin-console/.env)", consoleEnv.DATABASE_URL)
  const gatewayTarget = databaseTarget("GATEWAY_DATABASE_URL (packages/gateway/.env)", gatewayEnv.GATEWAY_DATABASE_URL)

  process.stdout.write(`${recreate ? "Recreating local databases (existing data is wiped)" : "Setting up local databases"}\n`)
  await withAdmin(adminUrl, async (sql) => {
    for (const target of [consoleTarget, gatewayTarget]) {
      await ensureRole(sql, target)
      await ensureDatabase(sql, target)
    }
  })
  await enablePgvector(adminUrl, consoleTarget.database)
  for (const hook of await loadLocalDbHooks(ROOT)) {
    await hook.setupLocalDb({ adminUrl, consoleTarget, gatewayTarget, gatewayEnv })
  }
  process.stdout.write("Done. Start the admin console, complete /setup on first run, then start the gateway.\n")
}

try {
  await main()
} catch (error) {
  console.error(`setup:local-db failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
