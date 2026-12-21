import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { integrationAccessKeyTable, integrationObservedClientToolTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"

const MAX_TOOLS_PER_KEY = 256
export const OBSERVED_CLIENT_TOOL_RETENTION_DAYS = 30

function recentObservation() {
  return gt(integrationObservedClientToolTable.lastSeenAt, new Date(nowMs() - OBSERVED_CLIENT_TOOL_RETENTION_DAYS * 86_400_000))
}

function binding(tenantId: string, keyId: string) {
  return and(eq(integrationAccessKeyTable.tenantId, tenantId), eq(integrationAccessKeyTable.id, keyId))
}

function catalogue(tenantId: string, keyId: string) {
  return and(
    eq(integrationObservedClientToolTable.tenantId, tenantId),
    eq(integrationObservedClientToolTable.integrationAccessKeyId, keyId),
  )
}

function keyNotFound(): ApiError {
  return new ApiError(404, "Integration access key not found", "integration_key_not_found")
}

export function storeObservedClientTools(tenantId: string, keyId: string, toolNames: readonly string[]) {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const [key] = await tx
      .select({ id: integrationAccessKeyTable.id })
      .from(integrationAccessKeyTable)
      .where(
        and(
          binding(tenantId, keyId),
          eq(integrationAccessKeyTable.revoked, false),
          or(isNull(integrationAccessKeyTable.expiresAt), gt(integrationAccessKeyTable.expiresAt, new Date(nowMs()))),
        ),
      )
      .for("no key update")
    if (!key) throw keyNotFound()

    const names = [...new Set(toolNames)]
    const observedAt = sql`statement_timestamp()`
    await tx
      .insert(integrationObservedClientToolTable)
      .values(
        names.map((name) => ({
          tenantId,
          integrationAccessKeyId: keyId,
          name,
          firstSeenAt: observedAt,
          lastSeenAt: observedAt,
        })),
      )
      .onConflictDoUpdate({
        target: [
          integrationObservedClientToolTable.tenantId,
          integrationObservedClientToolTable.integrationAccessKeyId,
          integrationObservedClientToolTable.name,
        ],
        set: { lastSeenAt: sql`greatest(${integrationObservedClientToolTable.lastSeenAt}, excluded.last_seen_at)` },
      })

    const scope = catalogue(tenantId, keyId)
    const oldest = tx
      .select({ name: integrationObservedClientToolTable.name })
      .from(integrationObservedClientToolTable)
      .where(scope)
      .orderBy(
        desc(integrationObservedClientToolTable.lastSeenAt),
        sql`${integrationObservedClientToolTable.name} COLLATE "C"`,
      )
      .offset(MAX_TOOLS_PER_KEY)
    await tx
      .delete(integrationObservedClientToolTable)
      .where(and(scope, inArray(integrationObservedClientToolTable.name, oldest)))
  })
}

export function listObservedClientTools(tenantId: string, keyId: string) {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const [key] = await tx
      .select({ id: integrationAccessKeyTable.id })
      .from(integrationAccessKeyTable)
      .where(binding(tenantId, keyId))
    if (!key) throw keyNotFound()
    return tx
      .select({
        name: integrationObservedClientToolTable.name,
        firstSeenAt: integrationObservedClientToolTable.firstSeenAt,
        lastSeenAt: integrationObservedClientToolTable.lastSeenAt,
      })
      .from(integrationObservedClientToolTable)
      .where(and(catalogue(tenantId, keyId), recentObservation()))
      .orderBy(sql`${integrationObservedClientToolTable.name} COLLATE "C"`)
      .limit(MAX_TOOLS_PER_KEY)
  })
}
