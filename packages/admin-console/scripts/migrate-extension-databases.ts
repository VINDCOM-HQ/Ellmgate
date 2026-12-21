import { join } from "node:path"
import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"
import { ensureDatabase } from "./run-migrations"
import { bootLogger } from "./boot-logger"
import {
  configuredExtensionDatabases,
  findExtensionDatabases,
  runExtensionDatabaseMigrations,
} from "./extension-databases"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

const APP_ROOT = join(import.meta.dir, "..")

const databases = await findExtensionDatabases(APP_ROOT)

if (databases.length === 0) {
  bootLogger.error("no extension database is part of this build", { phase: "[extension-migrate]" })
  process.exit(1)
}

const configured = configuredExtensionDatabases(databases, process.env)

if (configured.length === 0) {
  bootLogger.error("no extension database URL is set", {
    phase: "[extension-migrate]",
    expected: databases.map((database) => database.urlEnv),
  })
  process.exit(1)
}

for (const { database, url } of configured) {
  const prefix = `[${database.name}-migrate]`
  try {
    await ensureDatabase(url)
  } catch (err) {
    bootLogger.warn("could not ensure database exists", { phase: prefix, error: err })
  }
  const client = postgres(url, { max: 1, ...postgresTlsOptions(url) })
  try {
    await runExtensionDatabaseMigrations(client, database, { logPrefix: prefix, failOnError: true })
    bootLogger.info("done", { phase: prefix })
  } catch (err) {
    bootLogger.error("migration runner failed", { phase: prefix, error: err })
    process.exitCode = 1
  } finally {
    await client.end()
  }
}
