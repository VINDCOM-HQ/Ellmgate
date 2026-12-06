import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { BUILT_IN_ROLES, GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { CONSOLE_PERMISSION_KEYS } from "#lib/role-permission-catalogue.ts"

const available = await scratchPostgresAvailable()
const MIGRATION = "0276_built_in_admin_roles"
const migrationsDir = join(import.meta.dir, "..", "..", "..", "migrations")

let scratch: ScratchDatabase | undefined

async function statements(file: string): Promise<string[]> {
  const source = await readFile(file, "utf8")
  return source
    .split("--> statement-breakpoint")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

async function run(file: string): Promise<void> {
  for (const statement of await statements(file)) {
    if (statement.startsWith('DELETE FROM "__migrations"')) continue
    await scratch!.sql.unsafe(statement)
  }
}

type RoleRow = {
  id: string
  name: string
  permissions: Record<string, unknown>
  is_system: boolean
  applicability: string
}
type NoteRow = { role_id: string; step: string }

const WITHOUT_CONTENT = CONSOLE_PERMISSION_KEYS.filter((key) => key !== "view_observability_content").sort()

describe.skipIf(!available)(`${MIGRATION} migration`, () => {
  const tenantId = randomUUID()
  const otherTenantId = randomUUID()
  const ids = {
    admin: randomUUID(),
    developer: randomUUID(),
    viewer: randomUUID(),
    opsViewer: randomUUID(),
    customAdmin: randomUUID(),
    everyoneAdmin: randomUUID(),
    everyoneContent: randomUUID(),
    customNamedReader: randomUUID(),
    plain: randomUUID(),
    otherOpsViewer: randomUUID(),
  }
  const json = (value: Record<string, unknown>) => scratch!.sql.json(value as never)

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("built_in_roles"), (file) => !file.startsWith(MIGRATION))
    await scratch.migrate()
    const sql = scratch.sql
    await sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = replica")
      for (const id of [tenantId, otherTenantId]) {
        await tx`
          INSERT INTO "tenant" (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
          VALUES (${id}, 'Acme', ${`acme-${id}`}, ${id}, ${id}, 'sealed')
        `
      }
      await tx`
        INSERT INTO "role" (id, tenant_id, name, permissions, is_system, applicability, idp_group_ids, entra_group_ids)
        VALUES
          (${ids.admin}, ${tenantId}, 'Admin', ${json({ console_access: true, admin: true, view_observability_content: true, manage_models: true, effortPolicy: { maxEffort: "high" } })}, true, 'explicit_subjects', '["local_admin_group"]', '[]'),
          (${ids.developer}, ${tenantId}, 'Developer', ${json({ use_agent: true, use_tools: true })}, true, 'tenant_default', '[]', '[]'),
          (${ids.viewer}, ${tenantId}, 'Viewer', ${json({ use_agent: true })}, true, 'tenant_default', '[]', '[]'),
          (${ids.opsViewer}, ${tenantId}, 'Ops Viewer', ${json({ view_operational_logs: true })}, true, 'explicit_groups', '["ops"]', '[]'),
          (${ids.customAdmin}, ${tenantId}, 'IT admins', ${json({ console_access: true, admin: true, view_fleet: true, manage_ai: false })}, false, 'explicit_groups', '["it"]', '[]'),
          (${ids.everyoneAdmin}, ${tenantId}, 'Everyone admin', ${json({ admin: true })}, false, 'tenant_default', '[]', '[]'),
          (${ids.everyoneContent}, ${tenantId}, 'Everyone sees content', ${json({ use_agent: true, view_observability_content: true })}, false, 'tenant_default', '[]', '[]'),
          (${ids.customNamedReader}, ${tenantId}, 'Global Reader', ${json({ console_access: true, view_fleet: true })}, false, 'explicit_groups', '["readers"]', '[]'),
          (${ids.plain}, ${tenantId}, 'Engineers', ${json({ admin: false, view_fleet: true })}, false, 'explicit_groups', '["eng"]', '[]'),
          (${ids.otherOpsViewer}, ${otherTenantId}, 'Ops Viewer', ${json({ view_operational_logs: true })}, false, 'explicit_groups', '["ops"]', '[]')
      `
      await tx`
        INSERT INTO "role_subject_assignment" (tenant_id, role_id, subject_id, status, source, assigned_by, reason)
        VALUES (${tenantId}, ${ids.admin}, 'local:owner@acme.example', 'active', 'tenant_provisioning', 'tenant_provisioning', 'first administrator')
      `
    })
    await run(join(migrationsDir, `${MIGRATION}.sql`))
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  })

  async function roles(): Promise<RoleRow[]> {
    return scratch!.sql<RoleRow[]>`
      SELECT id, name, permissions, is_system, applicability FROM "role" WHERE tenant_id = ${tenantId} ORDER BY name
    `
  }

  async function byId(id: string): Promise<RoleRow> {
    const [row] = await scratch!.sql<RoleRow[]>`
      SELECT id, name, permissions, is_system, applicability FROM "role" WHERE id = ${id}
    `
    if (!row) throw new Error(`role ${id} missing`)
    return row
  }

  async function notes(): Promise<NoteRow[]> {
    return scratch!.sql<NoteRow[]>`SELECT role_id, step FROM "role_permission_migration_note" ORDER BY id`
  }

  async function stepsFor(id: string): Promise<string[]> {
    return (await notes()).filter((note) => note.role_id === id).map((note) => note.step)
  }

  it("turns the system Admin role into the Global Administrator, keeping its id, groups and assignments", async () => {
    const role = await byId(ids.admin)
    expect(role.name).toBe("Global Administrator")
    expect(role.is_system).toBe(true)
    expect(role.permissions).toEqual({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS, effortPolicy: { maxEffort: "high" } })
    const [assignment] = await scratch!.sql<{ role_id: string; status: string }[]>`
      SELECT role_id, status FROM "role_subject_assignment" WHERE subject_id = 'local:owner@acme.example'
    `
    expect(assignment).toEqual({ role_id: ids.admin, status: "active" })
    expect(await stepsFor(ids.admin)).toEqual(["admin_to_global_administrator"])
  })

  it("expands a legacy custom admin role to every console permission, content included, because admin already read content", async () => {
    const role = await byId(ids.customAdmin)
    expect(role.is_system).toBe(false)
    expect(Object.keys(role.permissions).sort()).toEqual([...CONSOLE_PERMISSION_KEYS].sort())
    expect(await stepsFor(ids.customAdmin)).toEqual(["admin_expanded_with_content"])
  })

  it("never grants conversation content to a tenant-wide legacy admin role", async () => {
    const role = await byId(ids.everyoneAdmin)
    expect(Object.keys(role.permissions).sort()).toEqual(WITHOUT_CONTENT)
    expect(await stepsFor(ids.everyoneAdmin)).toEqual(["admin_expanded"])
  })

  it("removes conversation content from a tenant-wide role without disabling the role", async () => {
    const role = await byId(ids.everyoneContent)
    expect(role.permissions).toEqual({ use_agent: true })
    expect(role.applicability).toBe("tenant_default")
    expect(await stepsFor(ids.everyoneContent)).toEqual(["tenant_default_content_removed"])
  })

  it("drops the admin key from every other role", async () => {
    expect((await byId(ids.plain)).permissions).toEqual({ view_fleet: true })
    const leftovers = await scratch!.sql`SELECT id FROM "role" WHERE permissions ? 'admin'`
    expect(leftovers).toHaveLength(0)
  })

  it("renames Viewer to User, demotes Ops Viewer to a custom role and keeps Developer app-only", async () => {
    expect((await byId(ids.viewer)).name).toBe("User")
    expect(await byId(ids.opsViewer)).toMatchObject({ name: "Ops Viewer", is_system: false })
    expect((await byId(ids.developer)).permissions).toEqual({ use_agent: true, use_tools: true })
    expect(await stepsFor(ids.opsViewer)).toEqual(["system_demoted"])
  })

  it("renames a custom role that took a built-in name and seeds every built-in role once", async () => {
    expect((await byId(ids.customNamedReader)).name).toBe("Global Reader (custom)")
    const rows = await roles()
    for (const definition of BUILT_IN_ROLES) {
      const matches = rows.filter((row) => row.name === definition.name)
      expect(matches).toHaveLength(1)
      expect(matches[0]?.is_system).toBe(true)
    }
    const seeded = rows.find((row) => row.name === "Audit Reader")
    expect(seeded?.permissions).toEqual({ console_access: true, view_audit_trail: true, view_operational_logs: true })
    expect(await stepsFor(seeded!.id)).toEqual(["seeded"])
  })

  it("is idempotent and records nothing on a second run", async () => {
    const before = await roles()
    const noteCount = (await notes()).length
    await run(join(migrationsDir, `${MIGRATION}.sql`))
    expect(await roles()).toEqual(before)
    expect(await notes()).toHaveLength(noteCount)
  })

  it("rolls back exactly what it changed, keeps later edits, and drops its notes", async () => {
    await scratch!.sql`
      UPDATE "role" SET permissions = permissions || ${json({ effortPolicy: { maxEffort: "low" } })} WHERE id = ${ids.customAdmin}
    `
    await run(join(migrationsDir, "rollback", `${MIGRATION}.down.sql`))

    expect(await byId(ids.admin)).toMatchObject({
      name: "Admin",
      is_system: true,
      permissions: {
        console_access: true,
        admin: true,
        view_observability_content: true,
        manage_models: true,
        effortPolicy: { maxEffort: "high" },
      },
    })
    expect((await byId(ids.customAdmin)).permissions).toEqual({
      console_access: true,
      admin: true,
      view_fleet: true,
      manage_ai: false,
      effortPolicy: { maxEffort: "low" },
    })
    expect((await byId(ids.everyoneAdmin)).permissions).toEqual({ admin: true })
    expect((await byId(ids.everyoneContent)).permissions).toEqual({ use_agent: true, view_observability_content: true })
    expect((await byId(ids.plain)).permissions).toEqual({ admin: false, view_fleet: true })
    expect((await byId(ids.viewer)).name).toBe("Viewer")
    expect((await byId(ids.opsViewer)).is_system).toBe(true)
    expect((await byId(ids.otherOpsViewer)).is_system).toBe(false)
    expect((await byId(ids.customNamedReader)).name).toBe("Global Reader")
    const names = (await roles()).map((row) => row.name)
    expect(names).not.toContain("Audit Reader")
    expect(names).not.toContain("Security Administrator")
    const [table] = await scratch!.sql<{ exists: string | null }[]>`
      SELECT to_regclass('public.role_permission_migration_note')::text AS exists
    `
    expect(table?.exists).toBeNull()
  })
})
