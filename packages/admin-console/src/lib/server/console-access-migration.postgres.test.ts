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

const available = await scratchPostgresAvailable()
const MIGRATION = "0275_console_access_permission"
const migrationsDir = join(import.meta.dir, "..", "..", "..", "migrations")

let scratch: ScratchDatabase | undefined

async function statements(file: string): Promise<string[]> {
  const source = await readFile(file, "utf8")
  return source
    .split("--> statement-breakpoint")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

describe.skipIf(!available)(`${MIGRATION} migration`, () => {
  const tenantId = randomUUID()
  const otherTenantId = randomUUID()
  const roles = {
    admin: randomUUID(),
    developer: randomUUID(),
    customAdmin: randomUUID(),
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("console_access"), (file) => !file.startsWith(MIGRATION))
    await scratch.migrate()
    const sql = scratch.sql
    await sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = replica")
      await tx`
        INSERT INTO "role" (id, tenant_id, name, permissions, is_system, applicability, idp_group_ids, entra_group_ids)
        VALUES
          (${roles.admin}, ${tenantId}, 'Admin', ${sql.json({ admin: true, view_fleet: true })}, true, 'explicit_groups', '["g"]', '[]'),
          (${roles.developer}, ${tenantId}, 'Developer', ${sql.json({ use_agent: true })}, true, 'tenant_default', '[]', '[]'),
          (${roles.customAdmin}, ${otherTenantId}, 'Admin', ${sql.json({ view_fleet: true })}, false, 'explicit_groups', '["g"]', '[]')
      `
    })
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  })

  async function permissionsOf(id: string): Promise<Record<string, unknown>> {
    const [row] = await scratch!.sql<{ permissions: Record<string, unknown> }[]>`
      SELECT permissions FROM "role" WHERE id = ${id}
    `
    return row?.permissions ?? {}
  }

  it("adds console_access to the seeded Admin role only, keeping its other permissions", async () => {
    for (const statement of await statements(join(migrationsDir, `${MIGRATION}.sql`))) {
      await scratch!.sql.unsafe(statement)
    }
    expect(await permissionsOf(roles.admin)).toEqual({ admin: true, view_fleet: true, console_access: true })
    expect(await permissionsOf(roles.developer)).toEqual({ use_agent: true })
    expect(await permissionsOf(roles.customAdmin)).toEqual({ view_fleet: true })
  })

  it("rolls back by removing only console_access", async () => {
    const rollback = await statements(join(migrationsDir, "rollback", `${MIGRATION}.down.sql`))
    await scratch!.sql.unsafe(rollback[0] as string)
    expect(await permissionsOf(roles.admin)).toEqual({ admin: true, view_fleet: true })
  })
})
