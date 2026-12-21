import { join } from "node:path"
import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"
import { ensureDatabase, runMigrationChains } from "./run-migrations"
import { consoleMigrationChains } from "./enterprise-console-migrations"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

const DATABASE_URL = process.env.DATABASE_URL
const APP_ROOT = join(import.meta.dir, "..")

if (!DATABASE_URL) {
  console.error("[migrate] DATABASE_URL not set")
  process.exit(1)
}

try {
  await ensureDatabase(DATABASE_URL)
} catch (err) {
  const message = err instanceof Error ? err.message : String(err)
  console.warn(`[migrate] Could not ensure database exists: ${message}`)
}

const client = postgres(DATABASE_URL, { max: 1, ...postgresTlsOptions(DATABASE_URL) })

try {
  await runMigrationChains(client, await consoleMigrationChains(APP_ROOT), {
    logPrefix: "[migrate]",
  })
  console.log("[migrate] Done")
} catch (err) {
  const message = err instanceof Error ? err.message : String(err)
  console.error("[migrate] Migration runner failed:", message)
  process.exit(1)
} finally {
  await client.end()
}
