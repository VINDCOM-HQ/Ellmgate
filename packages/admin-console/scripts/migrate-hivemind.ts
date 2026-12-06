import { join } from "node:path"
import postgres from "postgres"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"
import { ensureDatabase, resolveHiveMindMigrationsDir, runHiveMindMigrations } from "./run-hivemind-migrations"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

const HIVEMIND_DATABASE_URL = process.env.HIVEMIND_DATABASE_URL
const APP_ROOT = join(import.meta.dir, "..")

if (!HIVEMIND_DATABASE_URL) {
  console.error("[hivemind-migrate] HIVEMIND_DATABASE_URL not set")
  process.exit(1)
}

try {
  await ensureDatabase(HIVEMIND_DATABASE_URL)
} catch (err) {
  const message = err instanceof Error ? err.message : String(err)
  console.warn(`[hivemind-migrate] Could not ensure database exists: ${message}`)
}

const migrationsDir = await resolveHiveMindMigrationsDir(APP_ROOT)
const client = postgres(HIVEMIND_DATABASE_URL, { max: 1 })

try {
  await runHiveMindMigrations(client, {
    migrationsDir,
    logPrefix: "[hivemind-migrate]",
    failOnError: true,
  })
  console.log("[hivemind-migrate] Done")
} catch (err) {
  const message = err instanceof Error ? err.message : String(err)
  console.error("[hivemind-migrate] Migration runner failed:", message)
  process.exit(1)
} finally {
  await client.end()
}
