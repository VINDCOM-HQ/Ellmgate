import { and, count, eq, inArray, ne, notExists, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import { enrollmentActivationTable, enrollmentTokenTable } from "#schema"
import { tokenStatus } from "./token-service"

export type EnrollmentTokenRow = typeof enrollmentTokenTable.$inferSelect

export type RevokeTokenOutcome =
  | { readonly kind: "not_found" }
  | { readonly kind: "revoked" | "already_revoked"; readonly row: EnrollmentTokenRow }

export type DeleteTokenOutcome =
  | { readonly kind: "deleted"; readonly row: EnrollmentTokenRow }
  | { readonly kind: "not_found" }
  | { readonly kind: "active" }
  | { readonly kind: "has_devices" }

export type RevokeTokenInput = {
  readonly tenantId: string
  readonly id: string
  readonly actorUserId: string | null
  readonly now: Date
}

export type DeleteTokenInput = { readonly tenantId: string; readonly id: string; readonly now: Date }

function managedToken(tenantId: string, id: string): SQL | undefined {
  return and(
    eq(enrollmentTokenTable.id, id),
    eq(enrollmentTokenTable.tenantId, tenantId),
    ne(enrollmentTokenTable.tokenClass, "bot_replica"),
  )
}

export async function findManagedToken(tenantId: string, id: string): Promise<EnrollmentTokenRow | null> {
  const [row] = await db().select().from(enrollmentTokenTable).where(managedToken(tenantId, id)).limit(1)
  return row ?? null
}

export async function deviceCountsByToken(
  tenantId: string,
  tokenIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (tokenIds.length === 0) return new Map()
  const rows = await db()
    .select({ tokenId: enrollmentActivationTable.tokenId, devices: count() })
    .from(enrollmentActivationTable)
    .where(
      and(eq(enrollmentActivationTable.tenantId, tenantId), inArray(enrollmentActivationTable.tokenId, [...tokenIds])),
    )
    .groupBy(enrollmentActivationTable.tokenId)
  return new Map(rows.map((row) => [row.tokenId, Number(row.devices)]))
}

export async function tokenDeviceCount(tenantId: string, tokenId: string): Promise<number> {
  return (await deviceCountsByToken(tenantId, [tokenId])).get(tokenId) ?? 0
}

export async function revokeEnrollmentToken(input: RevokeTokenInput): Promise<RevokeTokenOutcome> {
  const [revoked] = await db()
    .update(enrollmentTokenTable)
    .set({ revoked: true, revokedAt: input.now, revokedBy: input.actorUserId })
    .where(and(managedToken(input.tenantId, input.id), eq(enrollmentTokenTable.revoked, false)))
    .returning()
  if (revoked) return { kind: "revoked", row: revoked }
  const existing = await findManagedToken(input.tenantId, input.id)
  return existing ? { kind: "already_revoked", row: existing } : { kind: "not_found" }
}

export async function deleteEnrollmentToken(input: DeleteTokenInput): Promise<DeleteTokenOutcome> {
  return db().transaction(async (tx): Promise<DeleteTokenOutcome> => {
    const [token] = await tx
      .select()
      .from(enrollmentTokenTable)
      .where(managedToken(input.tenantId, input.id))
      .for("update")
      .limit(1)
    if (!token) return { kind: "not_found" }
    if (tokenStatus(token, input.now) === "active") return { kind: "active" }
    const [devices] = await tx
      .select({ value: count() })
      .from(enrollmentActivationTable)
      .where(eq(enrollmentActivationTable.tokenId, token.id))
    if (Number(devices?.value ?? 0) > 0) return { kind: "has_devices" }
    const [deleted] = await tx
      .delete(enrollmentTokenTable)
      .where(
        and(
          managedToken(input.tenantId, input.id),
          notExists(
            tx
              .select({ present: sql`1` })
              .from(enrollmentActivationTable)
              .where(eq(enrollmentActivationTable.tokenId, enrollmentTokenTable.id)),
          ),
        ),
      )
      .returning()
    return deleted ? { kind: "deleted", row: deleted } : { kind: "has_devices" }
  })
}
