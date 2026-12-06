import { db } from "#db"
import { consoleMigrationChains } from "../../../scripts/enterprise-console-migrations"
import { runMigrationChains, type Sql } from "../../../scripts/run-migrations"
import { logger } from "./server-logger"

function migrationClient(): Sql {
  return db().$client
}

export async function runAutoMigrations(): Promise<void> {
  try {
    const chains = await consoleMigrationChains(process.cwd())
    await runMigrationChains(migrationClient(), chains, {
      logPrefix: "auto-migrate",
      logger,
      deferPgvectorOnProbeError: true,
    })
  } catch (err) {
    logger.error("auto-migrate: migration runner failed", { error: err })
    throw err
  }
}
