import { sql } from "drizzle-orm"
import { db } from "#db"
import { getActiveRlsScope, runWithRlsScope } from "@vindcom/admin-console-core/rls-scope-storage"

export async function withTelemetrySystemDb<T>(fn: () => Promise<T>): Promise<T> {
  const scope = getActiveRlsScope()
  return db().transaction(async (tx) => {
    const previous = await tx.execute<{ setting: string | null }>(
      sql`SELECT current_setting('app.telemetry_system', true) AS setting`,
    )
    await tx.execute(sql`SELECT set_config('app.telemetry_system', 'on', true)`)
    const result = await runWithRlsScope({ tx, mode: scope?.mode ?? "tenant", tenantId: scope?.tenantId }, fn)
    await tx.execute(sql`SELECT set_config('app.telemetry_system', ${previous[0]?.setting ?? ""}, true)`)
    return result
  })
}
