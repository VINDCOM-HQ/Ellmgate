import "./boot-fatal-handlers"
import { join } from "node:path"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

import postgres from "postgres"
import Redis from "ioredis"
import { ensureDatabase, runMigrationChains } from "./run-migrations"
import { consoleMigrationChains } from "./enterprise-console-migrations"
import { findHiveMindMigrationsDir, runHiveMindMigrations } from "./run-hivemind-migrations"
import { startupDependencyBypassEnabled } from "./startup-flags"
import { bootLogger } from "./boot-logger"
import { runBootRestore } from "./dr-restore-boot"

const DATABASE_URL = process.env.DATABASE_URL
const HIVEMIND_DATABASE_URL = process.env.HIVEMIND_DATABASE_URL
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

  const client = postgres(DATABASE_URL, { max: 1 })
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

const hiveMindMigrationsDir = HIVEMIND_DATABASE_URL ? await findHiveMindMigrationsDir(APP_ROOT) : null

if (!skipDependencyChecks && HIVEMIND_DATABASE_URL && !hiveMindMigrationsDir) {
  bootLogger.info("startup: HiveMind is not part of this build; skipping HiveMind migrations")
}

if (!skipDependencyChecks && HIVEMIND_DATABASE_URL && hiveMindMigrationsDir) {
  try {
    await ensureDatabase(HIVEMIND_DATABASE_URL)
  } catch (err) {
    bootLogger.warn("startup: could not ensure HiveMind database exists", { error: err })
  }

  const hiveMindClient = postgres(HIVEMIND_DATABASE_URL, { max: 1 })
  try {
    await runHiveMindMigrations(hiveMindClient, {
      migrationsDir: hiveMindMigrationsDir,
      logPrefix: "[startup:hivemind]",
      failOnError: false,
    })
  } catch (err) {
    bootLogger.error("startup: HiveMind migration runner failed", { error: err })
  } finally {
    await hiveMindClient.end()
  }
}

if (!skipDependencyChecks) {
  try {
    const client = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 3000 })
    client.on("error", () => {})
    await client.connect()
    bootLogger.info("startup: redis reachable")
    await client.quit()
  } catch (err) {
    bootLogger.warn("startup: redis not reachable", { error: err })
  }
}
