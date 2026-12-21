import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { resolveMigrationsDir, runMigrations } from "../../../scripts/run-migrations"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const SCRATCH_DB = `admin_console_test_mcp_access_${randomBytes(6).toString("hex")}`

function baseDatabaseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function isDedicatedTestDatabase(): boolean {
  const parsed = baseDatabaseUrl()
  if (!parsed) return false
  return /test/i.test(parsed.pathname.replace(/^\//, ""))
}

function maintenanceUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = "/postgres"
  return parsed.toString()
}

function scratchUrl(): string {
  const parsed = baseDatabaseUrl()
  if (!parsed) throw new Error("DATABASE_URL is not configured")
  parsed.pathname = `/${SCRATCH_DB}`
  return parsed.toString()
}

async function serverReachable(): Promise<boolean> {
  try {
    const admin = postgres(maintenanceUrl(), { max: 1 })
    try {
      await admin`SELECT 1`
      return true
    } finally {
      await admin.end()
    }
  } catch {
    return false
  }
}

const available = isDedicatedTestDatabase() && existsSync(migrationsDir) && (await serverReachable())

if (!available) {
  console.warn("[mcp-access.postgres] skipped — needs a reachable Postgres and a DATABASE_URL naming a 'test' database")
}

const HOME_TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const HOME_USER = "11110000-0000-4000-8000-0000000000a1"
const FOREIGN_USER = "22220000-0000-4000-8000-0000000000a2"
const HOME_ROLE = "11110000-0000-4000-8000-0000000000d1"
const HOME_DEPARTMENT = "11110000-0000-4000-8000-0000000000e1"
const HOME_SERVER = "11110000-0000-4000-8000-0000000000b1"
const HOME_SERVER_TWO = "11110000-0000-4000-8000-0000000000b2"
const FOREIGN_SERVER = "22220000-0000-4000-8000-0000000000b3"
const HOME_TOOL = "11110000-0000-4000-8000-0000000000c1"
const HOME_TOOL_TWO = "11110000-0000-4000-8000-0000000000c2"
const HOME_TOOL_THREE = "11110000-0000-4000-8000-0000000000c3"
const FOREIGN_TOOL = "22220000-0000-4000-8000-0000000000c4"
const HASH = "a".repeat(64)

type Sql = ReturnType<typeof postgres>
type Resolver = typeof import("./mcp-access").resolveMcpAccess

let sql: Sql
let resolveMcpAccess: Resolver

async function seedTenant(id: string, label: string): Promise<void> {
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${label}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
}

async function seedUser(id: string, tenantId: string, subject: string): Promise<void> {
  await sql`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "auth_source")
    VALUES (${id}, ${tenantId}, ${subject}, ${subject}, ${`${subject}@ellmgate.invalid`}, ${subject}, 'local')
  `
}

async function seedServer(id: string, tenantId: string, slug: string): Promise<void> {
  await sql`
    INSERT INTO "mcp_server" ("id", "tenant_id", "name", "slug", "type", "url", "approval_state", "enabled")
    VALUES (${id}, ${tenantId}, ${slug}, ${slug}, 'remote', ${`https://${slug}.invalid/mcp`}, 'approved', true)
  `
}

async function seedTool(id: string, tenantId: string, serverId: string, name: string): Promise<void> {
  await sql`
    INSERT INTO "mcp_tool" (
      "id", "tenant_id", "mcp_server_id", "tool_name", "wire_name",
      "definition_hash", "description_hash", "approval_state"
    )
    VALUES (${id}, ${tenantId}, ${serverId}, ${name}, ${`s__${name}`}, ${HASH}, ${"b".repeat(64)}, 'approved')
  `
}

async function insertServerGrant(values: {
  tenantId: string
  mcpServerId: string
  principalType: string
  column?: string
  principalId?: string
  effect: string
  enabled?: boolean
}): Promise<void> {
  const column = values.column ?? "principal_user_id"
  await sql.unsafe(
    `INSERT INTO "mcp_server_grant" (
       "id", "tenant_id", "mcp_server_id", "principal_type", "${column}",
       "effect", "enabled", "pinned_catalogue_hash", "pinned_catalogue_version"
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      randomUUID(),
      values.tenantId,
      values.mcpServerId,
      values.principalType,
      values.principalId ?? null,
      values.effect,
      values.enabled ?? true,
      HASH,
      0,
    ],
  )
}

async function insertToolGrant(values: {
  tenantId: string
  mcpToolId: string
  principalType: string
  column?: string
  principalId?: string
  effect: string
  enabled?: boolean
}): Promise<void> {
  const column = values.column ?? "principal_user_id"
  await sql.unsafe(
    `INSERT INTO "mcp_tool_grant" (
       "id", "tenant_id", "mcp_tool_id", "principal_type", "${column}", "effect", "enabled"
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      randomUUID(),
      values.tenantId,
      values.mcpToolId,
      values.principalType,
      values.principalId ?? null,
      values.effect,
      values.enabled ?? true,
    ],
  )
}

async function clearGrants(): Promise<void> {
  await sql`DELETE FROM "mcp_tool_grant"`
  await sql`DELETE FROM "mcp_server_grant"`
}

const homeSubject = { tenantId: HOME_TENANT, kind: "user", userId: HOME_USER } as const

beforeAll(async () => {
  if (!available) return
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
    await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
  } finally {
    await admin.end()
  }

  sql = postgres(scratchUrl(), { max: 1 })
  await runMigrations(sql, {
    migrationsDir: resolveMigrationsDir(join(repoRoot, "packages/admin-console")),
    logPrefix: "[mcp-access.postgres]",
  })

  const { initDbForScripts } = await import("#db")
  initDbForScripts(scratchUrl())
  resolveMcpAccess = (await import("./mcp-access")).resolveMcpAccess

  await seedTenant(HOME_TENANT, "home-tenant")
  await seedTenant(FOREIGN_TENANT, "foreign-tenant")
  await seedUser(HOME_USER, HOME_TENANT, "idp-home")
  await seedUser(FOREIGN_USER, FOREIGN_TENANT, "idp-foreign")
  await seedServer(HOME_SERVER, HOME_TENANT, "home")
  await seedServer(HOME_SERVER_TWO, HOME_TENANT, "home-two")
  await seedServer(FOREIGN_SERVER, FOREIGN_TENANT, "foreign")
  await seedTool(HOME_TOOL, HOME_TENANT, HOME_SERVER, "create_issue")
  await seedTool(HOME_TOOL_TWO, HOME_TENANT, HOME_SERVER, "delete_repo")
  await seedTool(HOME_TOOL_THREE, HOME_TENANT, HOME_SERVER_TWO, "search")
  await seedTool(FOREIGN_TOOL, FOREIGN_TENANT, FOREIGN_SERVER, "steal")

  await sql`INSERT INTO "role" ("id", "tenant_id", "name", "idp_group_ids", "applicability")
            VALUES (${HOME_ROLE}, ${HOME_TENANT}, 'engineers', ${sql.json(["group-alpha"])}, 'explicit_groups')`
  await sql`INSERT INTO "department" ("id", "tenant_id", "name", "code", "cost_centre", "path")
            VALUES (${HOME_DEPARTMENT}, ${HOME_TENANT}, 'Platform', 'PLAT', 'CC-1', '/plat')`
  await sql`INSERT INTO "user_department_membership" ("tenant_id", "user_id", "department_id", "effective_from")
            VALUES (${HOME_TENANT}, ${HOME_USER}, ${HOME_DEPARTMENT}, now() - interval '1 day')`
}, 180_000)

afterAll(async () => {
  if (!available) return
  if (sql) await sql.end()
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
}, 60_000)

describe.skipIf(!available)("resolveMcpAccess against a live schema", () => {
  test("the database refuses a disabled deny at both grant levels", async () => {
    await clearGrants()

    let serverDenyRejected = false
    try {
      await insertServerGrant({
        tenantId: HOME_TENANT,
        mcpServerId: HOME_SERVER,
        principalType: "user",
        principalId: HOME_USER,
        effect: "deny",
        enabled: false,
      })
    } catch {
      serverDenyRejected = true
    }
    expect(serverDenyRejected).toBe(true)

    let toolDenyRejected = false
    try {
      await insertToolGrant({
        tenantId: HOME_TENANT,
        mcpToolId: HOME_TOOL,
        principalType: "user",
        principalId: HOME_USER,
        effect: "deny",
        enabled: false,
      })
    } catch {
      toolDenyRejected = true
    }
    expect(toolDenyRejected).toBe(true)

    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "user",
      principalId: HOME_USER,
      effect: "allow",
      enabled: false,
    })
    const rows = await sql`SELECT "enabled" FROM "mcp_server_grant"`
    expect(rows).toHaveLength(1)
  })

  test("a principal with no grant resolves to zero servers", async () => {
    await clearGrants()
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.principalStatus).toBe("active")
    expect(decision.servers).toEqual([])
    expect(decision.allowedTools).toEqual([])
    expect(decision.deniedTools).toHaveLength(3)
  })

  test("a server allow reaches every tool inside the pin", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "user",
      principalId: HOME_USER,
      effect: "allow",
    })
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((entry) => entry.mcpServerId)).toEqual([HOME_SERVER])
    expect(decision.allowedTools).toHaveLength(2)
  })

  test("deny beats allow at both levels against real rows", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "user",
      principalId: HOME_USER,
      effect: "allow",
    })
    await insertToolGrant({
      tenantId: HOME_TENANT,
      mcpToolId: HOME_TOOL_TWO,
      principalType: "department",
      column: "principal_department_id",
      principalId: HOME_DEPARTMENT,
      effect: "deny",
    })
    const withToolDeny = await resolveMcpAccess(homeSubject)
    expect(withToolDeny.allowedTools.map((entry) => entry.mcpToolId)).toEqual([HOME_TOOL])
    expect(withToolDeny.deniedTools.find((entry) => entry.mcpToolId === HOME_TOOL_TWO)?.reason).toBe("explicit_deny")

    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "tenant_default",
      column: "principal_user_id",
      effect: "deny",
    })
    const withServerDeny = await resolveMcpAccess(homeSubject)
    expect(withServerDeny.allowedTools).toEqual([])
    expect(withServerDeny.servers).toEqual([])
  })

  test("a role allow reaches the user only with the matching group", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "role",
      column: "principal_role_id",
      principalId: HOME_ROLE,
      effect: "allow",
    })
    expect((await resolveMcpAccess(homeSubject)).allowedTools).toEqual([])
    const matched = await resolveMcpAccess({ ...homeSubject, idpGroups: ["group-alpha"] })
    expect(matched.allowedTools).toHaveLength(2)
  })

  test("a department allow reaches an active member", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER_TWO,
      principalType: "department",
      column: "principal_department_id",
      principalId: HOME_DEPARTMENT,
      effect: "allow",
    })
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((entry) => entry.mcpServerId)).toEqual([HOME_SERVER_TWO])
  })
})

describe.skipIf(!available)("foreign-tenant negative controls through the resolver", () => {
  test("control 1: another tenant's server never enters the decision", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: FOREIGN_TENANT,
      mcpServerId: FOREIGN_SERVER,
      principalType: "tenant_default",
      effect: "allow",
    })
    const decision = await resolveMcpAccess(homeSubject)
    expect(decision.servers.map((entry) => entry.mcpServerId)).not.toContain(FOREIGN_SERVER)
    expect(JSON.stringify(decision)).not.toContain(FOREIGN_SERVER)
  })

  test("control 2: another tenant's tool is never decided", async () => {
    await clearGrants()
    const decision = await resolveMcpAccess(homeSubject)
    const decided = [...decision.allowedTools, ...decision.deniedTools].map((entry) => entry.mcpToolId)
    expect(decided).not.toContain(FOREIGN_TOOL)
    expect(decided.sort()).toEqual([HOME_TOOL, HOME_TOOL_TWO, HOME_TOOL_THREE].sort())
  })

  test("control 3: a grant cannot name a resource from another tenant", async () => {
    let serverGrantRejected = false
    try {
      await insertServerGrant({
        tenantId: HOME_TENANT,
        mcpServerId: FOREIGN_SERVER,
        principalType: "user",
        principalId: HOME_USER,
        effect: "allow",
      })
    } catch {
      serverGrantRejected = true
    }
    expect(serverGrantRejected).toBe(true)

    let toolGrantRejected = false
    try {
      await insertToolGrant({
        tenantId: HOME_TENANT,
        mcpToolId: FOREIGN_TOOL,
        principalType: "user",
        principalId: HOME_USER,
        effect: "allow",
      })
    } catch {
      toolGrantRejected = true
    }
    expect(toolGrantRejected).toBe(true)
  })

  test("control 4: a user resolved under the wrong tenant is an unknown principal", async () => {
    await clearGrants()
    await insertServerGrant({
      tenantId: HOME_TENANT,
      mcpServerId: HOME_SERVER,
      principalType: "tenant_default",
      effect: "allow",
    })
    const decision = await resolveMcpAccess({ tenantId: FOREIGN_TENANT, kind: "user", userId: HOME_USER })
    expect(decision.principalStatus).toBe("unknown")
    expect(decision.servers).toEqual([])
    expect(decision.allowedTools).toEqual([])
  })
})

describe.skipIf(!available)("persona availability gates the persona lens against a live schema", () => {
  const PERSONA = "11110000-0000-4000-8000-0000000000f1"

  async function seedPersonaWithAudience(audience: { roleIds?: string[]; departmentIds?: string[] }) {
    await sql`DELETE FROM "persona_availability"`
    await sql`DELETE FROM "agent_persona" WHERE "id" = ${PERSONA}`
    await sql`INSERT INTO "agent_persona" ("id", "tenant_id", "name", "mode", "prompt", "permission")
              VALUES (${PERSONA}, ${HOME_TENANT}, 'release-helper', 'subagent', 'Help.', '{}'::jsonb)`
    await sql`INSERT INTO "persona_availability" ("tenant_id", "persona_name", "role_ids", "department_ids")
              VALUES (${HOME_TENANT}, 'release-helper', ${audience.roleIds ?? null}::uuid[],
                ${audience.departmentIds ?? null}::uuid[])`
    await clearGrants()
    for (const [principalType, column, principalId] of [
      ["user", "principal_user_id", HOME_USER],
      ["agent_persona", "principal_agent_persona_id", PERSONA],
    ] as const) {
      await insertServerGrant({
        tenantId: HOME_TENANT,
        mcpServerId: HOME_SERVER,
        principalType,
        column,
        principalId,
        effect: "allow",
      })
    }
  }

  test("a member of the persona's audience department gets the persona's MCP tools", async () => {
    await seedPersonaWithAudience({ departmentIds: [HOME_DEPARTMENT] })
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA })
    expect(decision.principalStatus).toBe("active")
    expect(decision.allowedTools.map((entry) => entry.toolName).sort()).toEqual(["create_issue", "delete_repo"])
  })

  test("a person outside the persona's audience gets no persona-keyed MCP tool", async () => {
    await seedPersonaWithAudience({ roleIds: [HOME_ROLE] })
    const outside = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA })
    expect(outside.principalStatus).toBe("unknown")
    expect(outside.allowedTools).toEqual([])
    expect(outside.servers).toEqual([])
    const inside = await resolveMcpAccess({ ...homeSubject, idpGroups: ["group-alpha"], agentPersonaId: PERSONA })
    expect(inside.allowedTools).toHaveLength(2)
  })

  test("foreign-tenant control: an availability row in another tenant leaves the home persona alone", async () => {
    await seedPersonaWithAudience({})
    await sql`DELETE FROM "persona_availability"`
    await sql`INSERT INTO "persona_availability" ("tenant_id", "persona_name", "user_ids")
              VALUES (${FOREIGN_TENANT}, 'release-helper', ARRAY[${FOREIGN_USER}]::uuid[])`
    const decision = await resolveMcpAccess({ ...homeSubject, agentPersonaId: PERSONA })
    expect(decision.allowedTools).toHaveLength(2)
  })
})
