import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { enrollmentActivationTable, enrollmentTokenTable } from "#schema"

export type DeviceGroupEnrollment = {
  readonly activation: { readonly id: string } | null
  readonly userKey: { readonly key: { readonly activationId: string } } | null
}

export type ActivationToken = { readonly tokenId: string; readonly tokenClass: string }

export type ActivationTokenLookup = (tenantId: string, activationId: string) => Promise<ActivationToken | null>

const BOT_REPLICA_TOKEN_CLASS = "bot_replica"

export function enrollmentActivationId(enrollment: DeviceGroupEnrollment | undefined): string | null {
  if (!enrollment) return null
  return enrollment.activation?.id ?? enrollment.userKey?.key.activationId ?? null
}

export const activationTokenOf: ActivationTokenLookup = async (tenantId, activationId) => {
  const [row] = await db()
    .select({ tokenId: enrollmentTokenTable.id, tokenClass: enrollmentTokenTable.tokenClass })
    .from(enrollmentActivationTable)
    .innerJoin(enrollmentTokenTable, eq(enrollmentTokenTable.id, enrollmentActivationTable.tokenId))
    .where(
      and(
        eq(enrollmentActivationTable.id, activationId),
        eq(enrollmentActivationTable.tenantId, tenantId),
        eq(enrollmentTokenTable.tenantId, tenantId),
      ),
    )
    .limit(1)
  return row ?? null
}

export async function deviceAuditGroupId(
  tenantId: string,
  enrollment: DeviceGroupEnrollment | undefined,
  lookup: ActivationTokenLookup = activationTokenOf,
): Promise<string | null> {
  const activationId = enrollmentActivationId(enrollment)
  if (activationId === null) return null
  const token = await lookup(tenantId, activationId)
  if (!token || token.tokenClass === BOT_REPLICA_TOKEN_CLASS) return null
  return token.tokenId
}
