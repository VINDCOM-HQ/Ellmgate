import { eq } from "drizzle-orm"
import { db } from "#db"
import { managedConfigListTable } from "#schema"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { ConfigLists } from "#lib/config-lists.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const rows = await db()
      .select({ configKey: managedConfigListTable.configKey, entries: managedConfigListTable.entries })
      .from(managedConfigListTable)
      .where(eq(managedConfigListTable.tenantId, auth.tenantId))
    const data = rows.flatMap((row) => {
      const parsed = ConfigLists.Entry.safeParse(row)
      return parsed.success ? [parsed.data] : []
    })
    return Response.json({ data }, { headers: { "cache-control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
