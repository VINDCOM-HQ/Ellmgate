import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable, userTable } from "#schema"

export namespace PciMode {
  export async function forTenant(tenantId: string): Promise<boolean> {
    const [row] = await db()
      .select({ pciMode: tenantTable.pciMode })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    return row?.pciMode === true
  }

  export async function forUser(userUuid: string): Promise<boolean> {
    const [row] = await db()
      .select({ pciMode: tenantTable.pciMode })
      .from(userTable)
      .innerJoin(tenantTable, eq(userTable.tenantId, tenantTable.id))
      .where(eq(userTable.id, userUuid))
      .limit(1)
    return row?.pciMode === true
  }
}
