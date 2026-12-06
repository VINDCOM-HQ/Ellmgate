import { sql } from "drizzle-orm"
import { db, type Database } from "./db"
import { isReadReplicaUrlConfigured, readDb } from "./read-replica"

export interface RuntimeDatabaseRole {
  superuser: boolean
  bypassRls: boolean
  rowSecurity: string
}

export function assertSafeRuntimeRole(role: RuntimeDatabaseRole): void {
  if (role.superuser || role.bypassRls || role.rowSecurity !== "on") {
    throw new Error(
      "Admin Console requires a PostgreSQL runtime role without SUPERUSER or BYPASSRLS, with row_security enabled. Use the dedicated application database role provisioned by the deployment.",
    )
  }
}

export async function assertDatabaseRuntimeRole(database: Database = db()): Promise<void> {
  const rows = await database.execute<{ superuser: boolean; bypassRls: boolean; rowSecurity: string }>(sql`
    SELECT rolsuper AS superuser, rolbypassrls AS "bypassRls", current_setting('row_security') AS "rowSecurity"
    FROM pg_roles WHERE rolname = current_user
  `)
  if (!rows[0]) throw new Error("Cannot verify the PostgreSQL runtime role")
  assertSafeRuntimeRole(rows[0])
}

export async function assertConsoleDatabaseRoles(): Promise<void> {
  await assertDatabaseRuntimeRole()
  if (isReadReplicaUrlConfigured()) await assertDatabaseRuntimeRole(readDb())
}
