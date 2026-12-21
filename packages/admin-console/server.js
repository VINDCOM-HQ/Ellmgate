import "./scripts/boot-fatal-handlers.ts"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { createServer as createHttpServer } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import postgres from "postgres"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import Redis from "ioredis"
import { hydratePackageDotenvFromDisk } from "./scripts/hydrate-package-dotenv.mjs"
import { nativeConsoleTls, readConsoleTlsOptions } from "./scripts/console-tls.mjs"
import { redisTlsOptions, requireRedisTransport } from "./scripts/redis-tls.ts"
import { resolveBrandingPaths, seedBrandingFromDefaults } from "./scripts/seed-branding.mjs"
import { runMigrationChains } from "./scripts/run-migrations.ts"
import { consoleMigrationChains } from "./scripts/enterprise-console-migrations.ts"
import {
  configuredExtensionDatabases,
  findExtensionDatabases,
  runExtensionDatabaseMigrations,
} from "./scripts/extension-databases.ts"
import { bootLogger } from "./scripts/boot-logger.ts"
import { labelBodylessMachineApiRequest } from "./scripts/machine-api-request.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
hydratePackageDotenvFromDisk(__dirname)
const tlsOptions = readConsoleTlsOptions(nativeConsoleTls(process.env))
const server = tlsOptions ? createHttpsServer(tlsOptions, serveConsole) : createHttpServer(serveConsole)

const PORT = parseInt(process.env.PORT || "3000", 10)
const HOST = process.env.HOST || "0.0.0.0"
const DATABASE_URL = process.env.DATABASE_URL
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379"
requireRedisTransport(REDIS_URL, process.env)
const redisTls = redisTlsOptions(REDIS_URL)
const { handler } = await import("./build/handler.js")

if (DATABASE_URL && process.env.POSTGRES_PASSWORD) {
  try {
    const dbUrl = new URL(DATABASE_URL)
    const targetUser = decodeURIComponent(dbUrl.username)
    const targetPassword = decodeURIComponent(dbUrl.password)
    const targetDb = dbUrl.pathname.slice(1)
    const adminUrl = new URL(dbUrl)
    adminUrl.username = "postgres"
    adminUrl.password = encodeURIComponent(process.env.POSTGRES_PASSWORD)
    adminUrl.pathname = "/postgres"

    const admin = postgres(adminUrl.href, { max: 1, ...postgresTlsOptions(adminUrl.href) })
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
  const client = postgres(DATABASE_URL, { max: 1, ...postgresTlsOptions(DATABASE_URL) })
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

for (const { database, url } of configuredExtensionDatabases(await findExtensionDatabases(__dirname), process.env)) {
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
    ...redisTls,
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

function withSecurityHeaders(req, res, next) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value)
  }
  if (tlsOptions) {
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
  }
  next(req, res)
}

function serveConsole(req, res) {
  labelBodylessMachineApiRequest(req)
  withSecurityHeaders(req, res, handler)
}

server.listen(PORT, HOST, () => {
  bootLogger.info(tlsOptions ? "HTTPS server listening" : "HTTP server listening", { host: HOST, port: PORT })
})
