import { nowMs } from "@vindcom/admin-console-core/clock"
import { eq } from "drizzle-orm"
import { requireRole } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { db } from "#db"
import { tenantDataKeyTable } from "#schema"
import { env } from "#runtime-env"
import { cryptoPeriodStatus, dataKeyCryptoPeriodDays } from "#lib/server/crypto-period.ts"
import { tenantDataKeyRingStatus } from "#lib/server/data-key-rotation/status.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_platform", "view_configuration"])

    const rows = await db()
      .select({
        provider: tenantDataKeyTable.provider,
        createdAt: tenantDataKeyTable.createdAt,
        rotatedAt: tenantDataKeyTable.rotatedAt,
      })
      .from(tenantDataKeyTable)
      .where(eq(tenantDataKeyTable.tenantId, auth.tenantId))

    const row = rows[0]
    const ring = await tenantDataKeyRingStatus(auth.tenantId)
    const lastRotated = row?.rotatedAt ?? row?.createdAt ?? null
    const periodDays = dataKeyCryptoPeriodDays()
    const period = cryptoPeriodStatus(lastRotated, periodDays, nowMs())

    return Response.json(
      {
        data: {
          keyProvider: env().KEY_PROVIDER ?? "builtin",
          initialised: Boolean(row),
          provider: row?.provider ?? null,
          createdAt: row?.createdAt ?? null,
          rotatedAt: row?.rotatedAt ?? null,
          cryptoPeriodDays: periodDays,
          ageDays: period.ageDays,
          overdue: period.overdue,
          dueInDays: period.dueInDays,
          activeVersion: ring.activeVersion,
          rotation: ring.rotation,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch (e) {
    return handleError(e)
  }
}
