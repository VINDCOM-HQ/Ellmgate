import "./boot-fatal-handlers"
import { join } from "node:path"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import Redis from "ioredis"
import { ensureDatabase, runMigrationChains } from "./run-migrations"
import { consoleMigrationChains } from "./enterprise-console-migrations"
import {
  configuredExtensionDatabases,
  findExtensionDatabases,
  runExtensionDatabaseMigrations,
} from "./extension-databases"
import { startupDependencyBypassEnabled } from "./startup-flags"
import { bootLogger } from "./boot-logger"
import { runBootRestore } from "./dr-restore-boot"
import { redisTlsOptions, requireRedisTransport } from "./redis-tls"

const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
const APP_ROOT = join(import.meta.dir, "..")

const skipDependencyChecks = startupDependencyBypassEnabled()

if (skipDependencyChecks) {
  bootLogger.warn("startup: dependency checks bypassed via ADMIN_CONSOLE_STARTUP_SKIP_DEPS=true")
}

if (!skipDependencyChecks && DATABASE_URL) {
  try {
    await ensureDatabase(DATABASE_URL)
  } catch (err) {
    bootLogger.warn("startup: could not ensure database exists", { error: err })
  }

  const client = postgres(DATABASE_URL, { max: 1, ...postgresTlsOptions(DATABASE_URL) })
  try {
    await runMigrationChains(client, await consoleMigrationChains(APP_ROOT), {
      logPrefix: "[startup]",
    })
  } catch (err) {
    bootLogger.error("startup: migration runner failed", { error: err })
    throw err
  } finally {
    await client.end()
  }
} else if (!skipDependencyChecks) {
  bootLogger.warn("startup: DATABASE_URL not set, skipping migrations")
}

if (!skipDependencyChecks && DATABASE_URL) {
  try {
    await runBootRestore()
  } catch (err) {
    bootLogger.error("startup: disaster recovery restore stopped the boot", { error: err })
    throw err
  }
}

const extensionDatabases = skipDependencyChecks
  ? []
  : configuredExtensionDatabases(await findExtensionDatabases(APP_ROOT), process.env)

for (const { database, url } of extensionDatabases) {
  try {
    await ensureDatabase(url)
  } catch (err) {
    bootLogger.warn("startup: could not ensure extension database exists", { database: database.name, error: err })
  }

  const extensionClient = postgres(url, { max: 1, ...postgresTlsOptions(url) })
  try {
    await runExtensionDatabaseMigrations(extensionClient, database, {
      logPrefix: `[startup:${database.name}]`,
      failOnError: false,
    })
  } catch (err) {
    bootLogger.error("startup: extension database migration runner failed", { database: database.name, error: err })
  } finally {
    await extensionClient.end()
  }
}

if (!skipDependencyChecks) {
  requireRedisTransport(REDIS_URL, process.env)
  const redisTls = redisTlsOptions(REDIS_URL)
  try {
    const client = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 3000, ...redisTls })
    client.on("error", () => {})
    await client.connect()
    bootLogger.info("startup: redis reachable")
    await client.quit()
  } catch (err) {
    bootLogger.warn("startup: redis not reachable", { error: err })
  }
}
