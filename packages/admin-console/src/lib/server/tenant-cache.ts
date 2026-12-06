import { eq, or } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { isUuidString } from "./idp-directory"
import { getCommandClient } from "./redis"

const CACHE_PREFIX = "tenant:idp:"
const CACHE_TTL_SECONDS = 600

async function cacheTenantMapping(idpDirectoryId: string, tenantId: string): Promise<void> {
  try {
    const redis = await getCommandClient()
    if (redis) {
      await redis.set(`${CACHE_PREFIX}${idpDirectoryId}`, tenantId, "EX", CACHE_TTL_SECONDS)
    }
  } catch {}
}

export const TenantCache = {
  async resolve(idpDirectoryId: string): Promise<string | null> {
    if (!idpDirectoryId.trim()) return null

    if (isUuidString(idpDirectoryId)) {
      const [tenantById] = await db()
        .select({ id: tenantTable.id })
        .from(tenantTable)
        .where(eq(tenantTable.id, idpDirectoryId))
        .limit(1)
      if (tenantById) {
        await cacheTenantMapping(idpDirectoryId, tenantById.id)
        return tenantById.id
      }
    }

    try {
      const redis = await getCommandClient()
      if (redis) {
        const cached = await redis.get(`${CACHE_PREFIX}${idpDirectoryId}`)
        if (cached) return cached
      }
    } catch {}

    const whereClause = isUuidString(idpDirectoryId)
      ? or(eq(tenantTable.idpDirectoryId, idpDirectoryId), eq(tenantTable.entraDirectoryId, idpDirectoryId))
      : eq(tenantTable.idpDirectoryId, idpDirectoryId)

    const [tenant] = await db().select({ id: tenantTable.id }).from(tenantTable).where(whereClause).limit(1)

    if (!tenant) return null

    await cacheTenantMapping(idpDirectoryId, tenant.id)

    return tenant.id
  },

  async invalidate(idpDirectoryId: string): Promise<void> {
    try {
      const redis = await getCommandClient()
      if (redis) {
        await redis.del(`${CACHE_PREFIX}${idpDirectoryId}`)
      }
    } catch {}
  },
}
