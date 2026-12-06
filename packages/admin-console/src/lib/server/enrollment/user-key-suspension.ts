import { and, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { userTable } from "#schema"
import type { AuditActor } from "./user-key-audit"
import { revokeUserKeysAroundUserLock } from "./user-key-revocation"
import { recordBotRevocation } from "#lib/server/enrollment/revocation-events.ts"
import { CredentialStateStore, type CredentialBump } from "#lib/server/credential-state-store.ts"

export type SuspensionKeyRevocation = {
  readonly tenantId: string
  readonly userId: string
  readonly actor: AuditActor
  readonly closedBy: string | null
  readonly now: Date
}

export type SuspensionOutcome = {
  readonly userKeysRevoked: number
  readonly credentials: CredentialBump | null
}

export async function suspendAndRevokeUserKeys(
  input: SuspensionKeyRevocation & { readonly suspendedAt: Date; readonly suspendedBy: string | null },
): Promise<SuspensionOutcome> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const bumps: CredentialBump[] = []
    const closed = await revokeUserKeysAroundUserLock(tx, { ...input, reason: "user_suspended" }, async () => {
      const rows = await tx
        .update(userTable)
        .set({ suspendedAt: input.suspendedAt, suspendedBy: input.suspendedBy, ...CredentialStateStore.bump() })
        .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
        .returning(CredentialStateStore.bumped)
      bumps.push(...rows)
    })
    await recordBotRevocation(input.tenantId, { kind: "user_offboarded", userId: input.userId }, tx)
    return { userKeysRevoked: closed.length, credentials: bumps[0] ?? null }
  })
}

export async function revokeKeysOfSuspendedUser(input: SuspensionKeyRevocation): Promise<SuspensionOutcome> {
  return withTenantDbTransaction(input.tenantId, async (tx) => {
    const bumps: CredentialBump[] = []
    const closed = await revokeUserKeysAroundUserLock(tx, { ...input, reason: "user_suspended" }, async () => {
      const rows = await tx
        .update(userTable)
        .set(CredentialStateStore.bump())
        .where(and(eq(userTable.id, input.userId), eq(userTable.tenantId, input.tenantId)))
        .returning(CredentialStateStore.bumped)
      bumps.push(...rows)
    })
    return { userKeysRevoked: closed.length, credentials: bumps[0] ?? null }
  })
}
