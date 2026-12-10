import { randomBytes } from "node:crypto"
import { join } from "node:path"
import postgres from "postgres"
import { runMigrations } from "./run-migrations"

const source = process.env.DATABASE_URL
if (!source) throw new Error("A local PostgreSQL connection is required")
const sourceUrl = new URL(source)
if (!["localhost", "127.0.0.1", "[::1]"].includes(sourceUrl.hostname)) {
  throw new Error("Scratch verification requires a local PostgreSQL server")
}
const databaseName = `ellmgate_observability_test_${randomBytes(8).toString("hex")}`
const gateway = Bun.argv[2] === "--gateway"
const gatewayRole = `${databaseName}_role`
const gatewayPassword = randomBytes(32).toString("hex")
const maintenanceUrl = new URL(sourceUrl)
maintenanceUrl.pathname = "/postgres"
const scratchUrl = new URL(sourceUrl)
scratchUrl.pathname = `/${databaseName}`
const maintenance = postgres(maintenanceUrl.toString(), { max: 1, onnotice: () => {} })
let created = false
let roleCreated = false
let exitCode = 1
try {
  await maintenance`CREATE DATABASE ${maintenance(databaseName)}`
  created = true
  if (gateway) {
    await maintenance.unsafe(
      `CREATE ROLE "${gatewayRole}" LOGIN PASSWORD '${gatewayPassword}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
    )
    roleCreated = true
    await maintenance`ALTER DATABASE ${maintenance(databaseName)} OWNER TO ${maintenance(gatewayRole)}`
    scratchUrl.username = gatewayRole
    scratchUrl.password = gatewayPassword
  }
  const scratch = postgres(scratchUrl.toString(), { max: 1, onnotice: () => {} })
  try {
    if (!gateway)
      await runMigrations(scratch, {
        migrationsDir: join(import.meta.dir, "../migrations"),
        logPrefix: "[scratch]",
      })
  } finally {
    await scratch.end()
  }
  const testFiles = Bun.argv.slice(gateway ? 3 : 2)
  if (testFiles.length === 0) throw new Error("Specify focused test files")
  const blankedDatabaseUrls = Object.fromEntries(
    Object.keys(process.env)
      .filter((key) => key.endsWith("_DATABASE_URL"))
      .map((key) => [key, ""]),
  )
  const child = Bun.spawn(
    gateway
      ? ["cargo", "test", "--offline", "--locked", "--no-default-features", "--lib", ...testFiles]
      : [process.execPath, "test", "--isolate", ...testFiles],
    {
      cwd: join(import.meta.dir, gateway ? "../../gateway" : ".."),
      stdio: ["inherit", "inherit", "inherit"],
      env: {
        ...process.env,
        ...blankedDatabaseUrls,
        ADMIN_CONSOLE_DOTENV_DISABLED: "1",
        DATABASE_URL: scratchUrl.toString(),
        USAGE_MIGRATION_TEST_DATABASE_URL: scratchUrl.toString(),
        OBSERVABILITY_TEST_DATABASE_URL: scratchUrl.toString(),
        GATEWAY_DATABASE_URL: "",
        GATEWAY_TEST_DATABASE_URL: gateway ? scratchUrl.toString() : "",
        REDIS_URL: "",
      },
    },
  )
  exitCode = await child.exited
} finally {
  if (created) await maintenance`DROP DATABASE ${maintenance(databaseName)} WITH (FORCE)`
  if (roleCreated) await maintenance`DROP ROLE ${maintenance(gatewayRole)}`
  await maintenance.end()
}
process.exit(exitCode)
