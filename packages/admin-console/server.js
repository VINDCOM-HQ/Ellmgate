import "./scripts/boot-fatal-handlers.ts"
import { readFileSync, existsSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { createServer as createHttpServer } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import postgres from "postgres"
import Redis from "ioredis"
import { hydratePackageDotenvFromDisk } from "./scripts/hydrate-package-dotenv.mjs"
import { resolveBrandingPaths, seedBrandingFromDefaults } from "./scripts/seed-branding.mjs"
import { runMigrationChains } from "./scripts/run-migrations.ts"
import { consoleMigrationChains } from "./scripts/enterprise-console-migrations.ts"
import { findHiveMindMigrationsDir, runHiveMindMigrations } from "./scripts/run-hivemind-migrations.ts"
import { bootLogger } from "./scripts/boot-logger.ts"
import { labelBodylessMachineApiRequest } from "./scripts/machine-api-request.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
hydratePackageDotenvFromDisk(__dirname)
const { handler } = await import("./build/handler.js")

const PORT = parseInt(process.env.PORT || "3000", 10)
const HOST = process.env.HOST || "0.0.0.0"
const DATABASE_URL = process.env.DATABASE_URL
const HIVEMIND_DATABASE_URL = process.env.HIVEMIND_DATABASE_URL
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"

const TLS_CERT = process.env.TLS_CERT || ""
const TLS_KEY = process.env.TLS_KEY || ""
const TLS_CA = process.env.TLS_CA || ""

if (DATABASE_URL && process.env.POSTGRES_PASSWORD) {
  try {
    const dbUrl = new URL(DATABASE_URL)
    const targetUser = decodeURIComponent(dbUrl.username)
    const targetPassword = decodeURIComponent(dbUrl.password)
    const targetDb = dbUrl.pathname.slice(1)
    const adminUrl = `postgresql://postgres:${encodeURIComponent(process.env.POSTGRES_PASSWORD)}@${dbUrl.host}/postgres`

    const admin = postgres(adminUrl, { max: 1 })
    try {
      const userExists = await admin`SELECT 1 FROM pg_roles WHERE rolname = ${targetUser}`
      if (userExists.length === 0) {
        await admin.unsafe(`CREATE USER "${targetUser}" WITH PASSWORD '${targetPassword.replaceAll("'", "''")}'`)
        bootLogger.info("startup: created database user")
      }

      const dbExists = await admin`SELECT 1 FROM pg_database WHERE datname = ${targetDb}`
      if (dbExists.length === 0) {
        await admin.unsafe(`CREATE DATABASE "${targetDb}" OWNER "${targetUser}"`)
        bootLogger.info("startup: created database", { database: targetDb })
      }
    } finally {
      await admin.end()
    }
  } catch (err) {
    bootLogger.warn("startup: database auto-provision skipped", { error: err })
  }
}

if (DATABASE_URL) {
  const client = postgres(DATABASE_URL, { max: 1 })
  try {
    await runMigrationChains(client, await consoleMigrationChains(__dirname), {
      logPrefix: "[startup]",
      failOnError: true,
    })
  } catch (err) {
    bootLogger.error("startup: migration runner failed", { error: err })
    throw err
  } finally {
    await client.end()
  }
} else {
  bootLogger.warn("startup: DATABASE_URL not set, skipping migrations")
}

const hiveMindMigrationsDir = HIVEMIND_DATABASE_URL ? await findHiveMindMigrationsDir(__dirname) : null
if (HIVEMIND_DATABASE_URL && !hiveMindMigrationsDir) {
  bootLogger.info("startup: HiveMind is not part of this build; skipping HiveMind migrations")
}
if (HIVEMIND_DATABASE_URL && hiveMindMigrationsDir) {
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

const REDIS_CONNECT_TIMEOUT_MS = 5000

function createRedisClient(label) {
  const client = new Redis(REDIS_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
    connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    retryStrategy(times) {
      return Math.min(times * 500, 5000)
    },
    enableOfflineQueue: true,
  })
  client.on("error", (err) => bootLogger.error("redis connection error", { client: label, error: err }))
  client.on("connect", () => bootLogger.info("redis connected", { client: label }))
  return client
}

{
  const cmdClient = createRedisClient("cmd")
  const subClient = createRedisClient("sub")

  try {
    await Promise.race([
      Promise.all([cmdClient.connect(), subClient.connect()]),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timed out after 5s")), REDIS_CONNECT_TIMEOUT_MS)),
    ])
    bootLogger.info("redis clients ready")

    globalThis.__redisCommandClient = cmdClient
    globalThis.__redisSubscriberClient = subClient
  } catch (err) {
    bootLogger.warn("startup: redis connection failed, server will start without Redis", { error: err })
    try {
      cmdClient.disconnect(false)
    } catch {}
    try {
      subClient.disconnect(false)
    } catch {}
  }
}

try {
  const { brandingDir, defaultsDir } = resolveBrandingPaths(__dirname)
  await seedBrandingFromDefaults({ appRoot: __dirname, brandingDir, defaultsDir })
} catch (err) {
  bootLogger.warn("startup: branding seed failed, continuing startup", { error: err })
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
}

const tlsEnabled = TLS_CERT && TLS_KEY && existsSync(TLS_CERT) && existsSync(TLS_KEY)

function withSecurityHeaders(req, res, next) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value)
  }
  if (tlsEnabled) {
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
  }
  next(req, res)
}

function serveConsole(req, res) {
  labelBodylessMachineApiRequest(req)
  withSecurityHeaders(req, res, handler)
}

if (tlsEnabled) {
  const options = {
    cert: readFileSync(TLS_CERT),
    key: readFileSync(TLS_KEY),
  }
  if (TLS_CA && existsSync(TLS_CA)) {
    options.ca = readFileSync(TLS_CA)
  }
  const server = createHttpsServer(options, serveConsole)
  server.listen(PORT, HOST, () => {
    bootLogger.info("HTTPS server listening", { host: HOST, port: PORT })
  })
} else {
  if (TLS_CERT || TLS_KEY) {
    bootLogger.warn("TLS_CERT or TLS_KEY set but file(s) not found, falling back to HTTP")
  }
  const server = createHttpServer(serveConsole)
  server.listen(PORT, HOST, () => {
    bootLogger.info("HTTP server listening", { host: HOST, port: PORT })
  })
}
