import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerTable } from "#schema"

export async function mcpServerExistsForTenant(tenantId: string, serverId: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: mcpServerTable.id })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, tenantId), eq(mcpServerTable.id, serverId)))
    .limit(1)
  return row !== undefined
}
