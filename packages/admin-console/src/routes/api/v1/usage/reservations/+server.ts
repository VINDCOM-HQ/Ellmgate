import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { and, eq, gte, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { gatewayBudgetReservationTable, tokenLimitReservationTable } from "#schema"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { RESERVATION_HEALTH_PERMISSIONS } from "#lib/access-permissions.ts"
import { handleError, parseInput } from "#lib/server/api-utils.ts"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import type { RequestHandler } from "./$types"

type ReservationSummary = {
  heldCount: number
  settledCount: number
  heldTokens: number
  heldCostMicroCents: number
  unpricedHeldCount: number
  oldestHeldAt: string | null
}

const Query = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) })

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, RESERVATION_HEALTH_PERMISSIONS)
    const { days } = parseInput(Query, { days: url.searchParams.get("days") ?? undefined })
    const from = new Date(nowMs() - days * 86_400_000)
    const data = await withTenantDbTransaction(auth.tenantId, async (tx) => {
      const summaries: Record<string, ReservationSummary> = {}
      for (const [kind, table] of [
        ["ordinary", tokenLimitReservationTable],
        ["integration", gatewayBudgetReservationTable],
      ] as const) {
        const [row] = await tx
          .select({
            heldCount: sql<number>`COUNT(*) FILTER (WHERE ${table.status} = 'reserved')::int`,
            settledCount: sql<number>`COUNT(*) FILTER (WHERE ${table.status} = 'settled')::int`,
            heldTokens: sql<string>`COALESCE(SUM(COALESCE(${table.reservedInputTokens}, 0) + COALESCE(${table.reservedOutputTokens}, 0)) FILTER (WHERE ${table.status} = 'reserved'), 0)::bigint`,
            heldCostMicroCents: sql<string>`COALESCE(SUM(${table.reservedCostMicroCents}) FILTER (WHERE ${table.status} = 'reserved'), 0)::bigint`,
            unpricedHeldCount: sql<number>`COUNT(*) FILTER (WHERE ${table.status} = 'reserved' AND ${table.reservedCostMicroCents} IS NULL)::int`,
            oldestHeldAt: sql<string | null>`MIN(${table.createdAt}) FILTER (WHERE ${table.status} = 'reserved')`,
          })
          .from(table)
          .where(and(eq(table.tenantId, auth.tenantId), gte(table.createdAt, from)))
        summaries[kind] = {
          heldCount: Number(row?.heldCount ?? 0),
          settledCount: Number(row?.settledCount ?? 0),
          heldTokens: Number(row?.heldTokens ?? 0),
          heldCostMicroCents: Number(row?.heldCostMicroCents ?? 0),
          unpricedHeldCount: Number(row?.unpricedHeldCount ?? 0),
          oldestHeldAt: row?.oldestHeldAt ? HouseTimestamp.of(new Date(row.oldestHeldAt)) : null,
        }
      }
      return { ordinary: summaries.ordinary, integration: summaries.integration }
    })
    return Response.json({ data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    return handleError(error)
  }
}
