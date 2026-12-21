import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { cpSync, mkdirSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import {
  BOOT_TIMEOUT_MS,
  BUILD_TIMEOUT_MS,
  PACKAGE_ROOT,
  buildProductionBundle,
  provisionAppRole,
  randomEncryptionKey,
  startBuiltServer,
  type AppRole,
  type BuiltServer,
} from "./built-server.test-support"

const REDIS_URL = process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379"
const SERVICE_TOKEN = randomBytes(24).toString("hex")
const APP_ROOT_ENTRIES = ["server.js", "package.json", "scripts", "build", "migrations"] as const

async function redisReachable(): Promise<boolean> {
  try {
    const url = new URL(REDIS_URL)
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return false
    return await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: url.hostname, port: Number(url.port || 6379) })
      socket.setTimeout(2_000)
      socket.once("connect", () => {
        socket.destroy()
        resolve(true)
      })
      socket.once("timeout", () => {
        socket.destroy()
        resolve(false)
      })
      socket.once("error", () => resolve(false))
    })
  } catch {
    return false
  }
}

const available = (await scratchPostgresAvailable()) && (await redisReachable())
if (!available)
  console.warn("[built-server dotenv] skipped: needs a local throwaway Postgres test DATABASE_URL and Redis")

let scratch: ScratchDatabase | undefined
let appRole: AppRole | undefined
let appRoot: ScratchDir | undefined
let elsewhere: ScratchDir | undefined
const servers: { fromElsewhere?: BuiltServer; shellOverridden?: BuiltServer } = {}
const encryptionKey = randomEncryptionKey()

function secrets(): string[] {
  const list = [encryptionKey, SERVICE_TOKEN]
  if (scratch) list.push(scratch.url, new URL(scratch.url).password)
  if (appRole) list.push(appRole.url, appRole.password)
  return list
}

async function prepareAppRoot(): Promise<ScratchDir> {
  const root = await createScratchDir("ellmgate-dotenv-server")
  for (const entry of APP_ROOT_ENTRIES) {
    cpSync(join(PACKAGE_ROOT, entry), join(root.path, entry), { recursive: true })
  }
  for (const workspace of ["admin-console-core", "platform-core"]) {
    const coreSource = join(PACKAGE_ROOT, "..", workspace)
    const coreRuntime = join(root.path, "node_modules", "@vindcom", workspace)
    mkdirSync(coreRuntime, { recursive: true })
    for (const entry of ["package.json", "src"]) {
      cpSync(join(coreSource, entry), join(coreRuntime, entry), { recursive: true })
    }
  }
  writeFileSync(join(root.path, ".env"), "ADDRESS_HEADER=X-Forwarded-For\nXFF_DEPTH=1\n")
  return root
}

async function boot(cwd: string, shell: Record<string, string>): Promise<BuiltServer> {
  if (!appRole || !appRoot) throw new Error("fixtures missing")
  return startBuiltServer({
    mode: "insecure",
    databaseUrl: appRole.url,
    redisUrl: REDIS_URL,
    encryptionKey,
    secrets: secrets(),
    appRoot: appRoot.path,
    cwd,
    packageDotenv: true,
    extraEnv: { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN, BRANDING_DIR: join(appRoot.path, "branding"), ...shell },
  })
}

async function status(server: BuiltServer | undefined, path: string, headers: Record<string, string> = {}) {
  if (!server) throw new Error("server not started")
  const response = await fetch(`${server.origin}${path}`, { redirect: "manual", headers })
  await response.arrayBuffer()
  return response.status
}

describe.skipIf(!available)("server.js applies the package .env before adapter-node reads its settings", () => {
  beforeAll(
    async () => {
      scratch = await createScratchDatabase(scratchDatabaseName("built_dotenv"), () => true)
      appRole = await provisionAppRole({ scratchUrl: scratch.url, scratchSql: scratch.sql })
      await buildProductionBundle(secrets())
      appRoot = await prepareAppRoot()
      elsewhere = await createScratchDir("ellmgate-dotenv-cwd")
      cpSync(join(PACKAGE_ROOT, "migrations"), join(elsewhere.path, "migrations"), { recursive: true })
      servers.fromElsewhere = await boot(elsewhere.path, {})
      servers.shellOverridden = await boot(appRoot.path, { ADDRESS_HEADER: "X-Client-Ip" })
    },
    BUILD_TIMEOUT_MS + 2 * BOOT_TIMEOUT_MS,
  )

  afterAll(async () => {
    await servers.fromElsewhere?.stop()
    await servers.shellOverridden?.stop()
    await removeScratchDir(elsewhere)
    await removeScratchDir(appRoot)
    await scratch?.drop()
    await appRole?.drop()
  }, 120_000)

  describe("started from another working directory, where Bun does not load the package .env", () => {
    test("adapter-node uses the .env ADDRESS_HEADER, so a request without it answers 503", async () => {
      expect(await status(servers.fromElsewhere, "/api/v1/models")).toBe(503)
    })

    test("the same request through the proxy, with the header, is served", async () => {
      expect(await status(servers.fromElsewhere, "/api/v1/models", { "X-Forwarded-For": "198.51.100.40" })).toBe(401)
    })

    test("a direct caller on an internal route without the header falls back to its socket address", async () => {
      const path = "/internal/v1/gateway/enrollment-revocations"
      expect(await status(servers.fromElsewhere, path, { Authorization: "Bearer wrong" })).toBe(401)
    })
  })

  describe("with a shell export that the package .env overrides", () => {
    test("adapter-node and the hook both use the .env header", async () => {
      expect(await status(servers.shellOverridden, "/api/v1/models", { "X-Forwarded-For": "198.51.100.41" })).toBe(401)
    })

    test("the overridden shell header no longer resolves the client address", async () => {
      expect(await status(servers.shellOverridden, "/api/v1/models", { "X-Client-Ip": "198.51.100.42" })).toBe(503)
    })
  })
})
