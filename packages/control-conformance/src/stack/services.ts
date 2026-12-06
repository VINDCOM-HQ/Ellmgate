import { createHash } from "node:crypto"
import postgres from "postgres"
import { CONSOLE_DATABASE, CONSOLE_ROLE, type StackState } from "./state"
import { busyPortMessage, portFree } from "./ports"
import { childEnv, run } from "./processes"

const POSTGRES_IMAGE = "pgvector/pgvector:pg17"
const REDIS_IMAGE = "redis:7"
const TEST_NAME = /_test$/
export const GATEWAY_ROLE = "gateway"

export function gatewayRolePassword(state: StackState): string {
  return createHash("sha256").update(`gateway:${state.secrets.postgresPassword}`).digest("hex")
}

const POSTGRES_SUPERUSER = "postgres"

function localPostgresAdminUrl(state: StackState): string {
  const url = new URL(`postgresql://127.0.0.1:${state.ports.postgres}/postgres`)
  url.username = POSTGRES_SUPERUSER
  url.password = state.secrets.postgresPassword
  return url.toString()
}

export function postgresAdminUrl(state: StackState): string {
  return state.external.postgresAdminUrl ?? localPostgresAdminUrl(state)
}

export function redisUrl(state: StackState): string {
  return state.external.redisUrl ?? `redis://127.0.0.1:${state.ports.redis}`
}

export function databaseUrl(
  adminUrl: string,
  database: string,
  role?: { readonly name: string; readonly password: string },
): string {
  if (!TEST_NAME.test(database)) throw new Error(`refusing a database whose name does not end in _test: ${database}`)
  const url = new URL(adminUrl)
  url.pathname = `/${database}`
  if (role !== undefined) {
    url.username = role.name
    url.password = role.password
  }
  return url.toString()
}

function containerRunning(name: string, cwd: string): boolean {
  const result = run(["docker", "inspect", "-f", "{{.State.Running}}", name], cwd)
  return result.ok && result.output.trim() === "true"
}

export function externalAllowed(state: StackState, env: Readonly<Record<string, string | undefined>>): boolean {
  if (state.external.postgresAdminUrl === null && state.external.redisUrl === null) return true
  return env.CI === "true" || env.CONFORMANCE_ALLOW_EXTERNAL_SERVICES === "1"
}

async function claimContainerPort(port: number, what: string): Promise<void> {
  if (!(await portFree(port))) throw new Error(busyPortMessage(what, port))
}

export async function ensureContainers(state: StackState, cwd: string): Promise<void> {
  if (!externalAllowed(state, process.env)) {
    throw new Error(
      "external Postgres or Redis URLs are only used in CI or with CONFORMANCE_ALLOW_EXTERNAL_SERVICES=1, because the harness creates roles and databases there",
    )
  }
  if (state.external.postgresAdminUrl === null && !containerRunning(state.containers.postgres, cwd)) {
    run(["docker", "rm", "-f", state.containers.postgres], cwd)
    await claimContainerPort(state.ports.postgres, "Postgres container")
    const started = run(
      [
        "docker",
        "run",
        "-d",
        "--name",
        state.containers.postgres,
        "-e",
        "POSTGRES_USER=postgres",
        "-e",
        "POSTGRES_PASSWORD",
        "-p",
        `127.0.0.1:${state.ports.postgres}:5432`,
        POSTGRES_IMAGE,
      ],
      cwd,
      childEnv({ POSTGRES_PASSWORD: state.secrets.postgresPassword }),
    )
    if (!started.ok)
      throw new Error("could not start the Postgres container. Start Docker, or commit with GUARD_SKIP=controls")
  }
  if (state.external.redisUrl === null && !containerRunning(state.containers.redis, cwd)) {
    run(["docker", "rm", "-f", state.containers.redis], cwd)
    await claimContainerPort(state.ports.redis, "Redis container")
    const started = run(
      [
        "docker",
        "run",
        "-d",
        "--name",
        state.containers.redis,
        "-p",
        `127.0.0.1:${state.ports.redis}:6379`,
        REDIS_IMAGE,
      ],
      cwd,
    )
    if (!started.ok)
      throw new Error("could not start the Redis container. Start Docker, or commit with GUARD_SKIP=controls")
  }
}

export function removeContainers(state: StackState, cwd: string): void {
  run(["docker", "rm", "-f", state.containers.postgres, state.containers.redis], cwd)
}

export async function waitForPostgres(adminUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const sql = postgres(adminUrl, { max: 1, connect_timeout: 3, onnotice: () => undefined })
    try {
      await sql`SELECT 1`
      return
    } catch {
      await Bun.sleep(1000)
    } finally {
      await sql.end({ timeout: 1 })
    }
  }
  throw new Error("Postgres did not become ready")
}

const HEX_SECRET = /^[0-9a-f]{64}$/

function literal(secret: string): string {
  if (!HEX_SECRET.test(secret)) throw new Error("a generated database password is not 64 hex characters")
  return `'${secret}'`
}

async function canLogIn(adminUrl: string, role: string, password: string): Promise<boolean> {
  const url = new URL(adminUrl)
  url.username = role
  url.password = password
  const sql = postgres(url.toString(), { max: 1, connect_timeout: 3, onnotice: () => undefined })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end({ timeout: 1 })
  }
}

async function ensureGatewayRole(sql: postgres.Sql, state: StackState): Promise<void> {
  const exists = (await sql`SELECT 1 FROM pg_roles WHERE rolname = ${GATEWAY_ROLE}`).length > 0
  if (!exists) {
    await sql.unsafe(
      `CREATE ROLE ${GATEWAY_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${literal(gatewayRolePassword(state))}`,
    )
    return
  }
  if (state.external.postgresAdminUrl === null) {
    await sql.unsafe(`ALTER ROLE ${GATEWAY_ROLE} LOGIN PASSWORD ${literal(gatewayRolePassword(state))}`)
    return
  }
  if (!(await canLogIn(postgresAdminUrl(state), GATEWAY_ROLE, gatewayRolePassword(state)))) {
    throw new Error(
      `the external Postgres already has a ${GATEWAY_ROLE} role the harness did not create; use a dedicated server`,
    )
  }
}

export async function ensureDatabases(state: StackState, gatewayDatabases: readonly string[]): Promise<void> {
  const sql = postgres(postgresAdminUrl(state), { max: 1, onnotice: () => undefined })
  try {
    const role = await sql`SELECT 1 FROM pg_roles WHERE rolname = ${CONSOLE_ROLE}`
    const verb = role.length === 0 ? "CREATE" : "ALTER"
    await sql.unsafe(
      `${verb} ROLE ${CONSOLE_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${literal(state.secrets.consolePassword)}`,
    )
    await ensureGatewayRole(sql, state)
    for (const database of [CONSOLE_DATABASE, ...gatewayDatabases]) {
      if (!TEST_NAME.test(database)) throw new Error(`refusing to create ${database}`)
      const exists = await sql`SELECT 1 FROM pg_database WHERE datname = ${database}`
      if (exists.length > 0) continue
      const owner = database === CONSOLE_DATABASE ? CONSOLE_ROLE : GATEWAY_ROLE
      await sql.unsafe(`CREATE DATABASE ${database} OWNER ${owner}`)
    }
  } finally {
    await sql.end({ timeout: 1 })
  }
  const consoleDb = postgres(databaseUrl(postgresAdminUrl(state), CONSOLE_DATABASE), {
    max: 1,
    onnotice: () => undefined,
  })
  try {
    await consoleDb`CREATE EXTENSION IF NOT EXISTS vector`
  } finally {
    await consoleDb.end({ timeout: 1 })
  }
}

export type OwnedDatabase = {
  readonly name: string
  readonly role: string
  readonly password: string
  readonly extensions: readonly string[]
}

const SQL_NAME = /^[a-z][a-z0-9_]{0,62}$/

function refuseUnsafeNames(database: OwnedDatabase): void {
  if (!TEST_NAME.test(database.name) || !SQL_NAME.test(database.name))
    throw new Error(`refusing to create ${database.name}`)
  if (!SQL_NAME.test(database.role)) throw new Error(`refusing the role name ${database.role}`)
  const unsafe = database.extensions.find((extension) => !SQL_NAME.test(extension))
  if (unsafe !== undefined) throw new Error(`refusing the Postgres extension name ${unsafe}`)
}

async function ensureOwnerRole(sql: postgres.Sql, state: StackState, database: OwnedDatabase): Promise<void> {
  const password = literal(database.password)
  const exists = (await sql`SELECT 1 FROM pg_roles WHERE rolname = ${database.role}`).length > 0
  if (!exists) {
    await sql.unsafe(
      `CREATE ROLE ${database.role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${password}`,
    )
    return
  }
  if (state.external.postgresAdminUrl === null) {
    await sql.unsafe(
      `ALTER ROLE ${database.role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${password}`,
    )
    return
  }
  if (!(await canLogIn(postgresAdminUrl(state), database.role, database.password))) {
    throw new Error(
      `the external Postgres already has a ${database.role} role the harness did not create; use a dedicated server`,
    )
  }
}

export async function ensureOwnedDatabase(state: StackState, database: OwnedDatabase): Promise<void> {
  refuseUnsafeNames(database)
  const sql = postgres(postgresAdminUrl(state), { max: 1, onnotice: () => undefined })
  try {
    await ensureOwnerRole(sql, state, database)
    const exists = await sql`SELECT 1 FROM pg_database WHERE datname = ${database.name}`
    if (exists.length === 0) await sql.unsafe(`CREATE DATABASE ${database.name} OWNER ${database.role}`)
  } finally {
    await sql.end({ timeout: 1 })
  }
  const owned = postgres(databaseUrl(postgresAdminUrl(state), database.name), { max: 1, onnotice: () => undefined })
  try {
    for (const extension of database.extensions) await owned.unsafe(`CREATE EXTENSION IF NOT EXISTS ${extension}`)
  } finally {
    await owned.end({ timeout: 1 })
  }
}

export type HarnessDatabases = {
  readonly gateway: readonly string[]
  readonly owned: readonly { readonly name: string; readonly role: string }[]
}

export async function dropHarnessDatabases(state: StackState, databases: HarnessDatabases): Promise<void> {
  const sql = postgres(postgresAdminUrl(state), { max: 1, onnotice: () => undefined })
  try {
    for (const database of [CONSOLE_DATABASE, ...databases.owned.map((owned) => owned.name), ...databases.gateway]) {
      if (!TEST_NAME.test(database) || !SQL_NAME.test(database)) throw new Error(`refusing to drop ${database}`)
      await sql.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    }
    await sql.unsafe(`DROP ROLE IF EXISTS ${CONSOLE_ROLE}`)
    for (const { role } of databases.owned) {
      if (!SQL_NAME.test(role)) throw new Error(`refusing to drop the role ${role}`)
      await sql.unsafe(`DROP ROLE IF EXISTS ${role}`)
    }
  } finally {
    await sql.end({ timeout: 1 })
  }
}

export async function deploymentTenant(
  state: StackState,
): Promise<{ readonly id: string; readonly tier: string | null; readonly licensed: boolean } | null> {
  const sql = postgres(databaseUrl(postgresAdminUrl(state), CONSOLE_DATABASE), { max: 1, onnotice: () => undefined })
  try {
    const rows = await sql<{ id: string; license_tier: string | null; has_key: boolean }[]>`
      SELECT id, license_tier, license_key_enc IS NOT NULL AS has_key FROM tenant WHERE is_deployment_tenant LIMIT 1
    `
    const row = rows[0]
    return row === undefined ? null : { id: row.id, tier: row.license_tier, licensed: row.has_key }
  } finally {
    await sql.end({ timeout: 1 })
  }
}
