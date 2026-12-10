import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm"
import { ConsoleChangeFields } from "#lib/server/console-change-fields.ts"
import { db } from "#db"
import { agentRegistrationTable, auditTrailTable, enrollmentActivationTable } from "#schema"
import { adminActor } from "./user-key-audit"
import { revokeKeysOfActivationsInTx } from "./user-key-revocation"
import { notBotReplica } from "./fleet-scope"
import { signAuditRow, signAuditRows } from "#lib/server/audit-signing.ts"

export type RevokeScope =
  | { readonly kind: "ids"; readonly ids: readonly string[] }
  | { readonly kind: "token"; readonly tokenId: string }
  | { readonly kind: "all" }

export type RevokeInput = {
  readonly tenantId: string
  readonly actorUserId: string | null
  readonly actorAuditId: string
  readonly actorEmail: string | null
  readonly clientAddress: string
  readonly scope: RevokeScope
  readonly now: Date
}

export type RevokeResult = {
  readonly revokedIds: readonly string[]
  readonly registrationsRevoked: number
  readonly userKeysRevoked: number
}

const NOTHING_REVOKED: RevokeResult = { revokedIds: [], registrationsRevoked: 0, userKeysRevoked: 0 }

const AUDIT_CHUNK = 500
const MAX_ADDRESS_LENGTH = 45

function scopeFilter(scope: RevokeScope): SQL | undefined {
  switch (scope.kind) {
    case "ids":
      return inArray(enrollmentActivationTable.id, [...scope.ids])
    case "token":
      return eq(enrollmentActivationTable.tokenId, scope.tokenId)
    case "all":
      return undefined
  }
}

function scopeLabel(scope: RevokeScope): "single" | "selected" | "token" | "all" {
  if (scope.kind === "ids") return scope.ids.length === 1 ? "single" : "selected"
  return scope.kind
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )
}

export async function revokeActivations(input: RevokeInput): Promise<RevokeResult> {
  if (input.scope.kind === "ids" && input.scope.ids.length === 0) return NOTHING_REVOKED
  const label = scopeLabel(input.scope)
  const ipAddress = input.clientAddress.slice(0, MAX_ADDRESS_LENGTH)
  return db().transaction(async (tx) => {
    await tx
      .select({ id: enrollmentActivationTable.id })
      .from(enrollmentActivationTable)
      .where(
        and(
          eq(enrollmentActivationTable.tenantId, input.tenantId),
          eq(enrollmentActivationTable.status, "active"),
          notBotReplica(),
          scopeFilter(input.scope),
        ),
      )
      .orderBy(asc(enrollmentActivationTable.id))
      .for("update")
    const revoked = await tx
      .update(enrollmentActivationTable)
      .set({ status: "revoked", revokedAt: input.now, revokedBy: input.actorUserId })
      .where(
        and(
          eq(enrollmentActivationTable.tenantId, input.tenantId),
          eq(enrollmentActivationTable.status, "active"),
          notBotReplica(),
          scopeFilter(input.scope),
        ),
      )
      .returning({
        id: enrollmentActivationTable.id,
        tokenId: enrollmentActivationTable.tokenId,
        deviceKeyThumbprint: enrollmentActivationTable.deviceKeyThumbprint,
      })
    if (revoked.length === 0) return NOTHING_REVOKED

    const ids = revoked.map((row) => row.id)
    const registrations = await tx
      .update(agentRegistrationTable)
      .set({ revokedAt: input.now, revokedBy: input.actorUserId })
      .where(
        and(
          eq(agentRegistrationTable.tenantId, input.tenantId),
          inArray(agentRegistrationTable.enrollmentActivationId, ids),
          isNull(agentRegistrationTable.revokedAt),
        ),
      )
      .returning({ id: agentRegistrationTable.id })
    const userKeys = await revokeKeysOfActivationsInTx(tx, {
      tenantId: input.tenantId,
      activationIds: ids,
      reason: "machine_revoked",
      actor: adminActor({ auditId: input.actorAuditId, email: input.actorEmail, clientAddress: input.clientAddress }),
      closedBy: input.actorUserId,
      now: input.now,
    })

    for (const chunk of chunks(revoked, AUDIT_CHUNK)) {
      await tx.insert(auditTrailTable).values(
        await signAuditRows(
          chunk.map((row) => ({
            tenantId: input.tenantId,
            actorId: input.actorAuditId,
            actorEmail: input.actorEmail,
            action: "enrollment_activation_revoke",
            resource: "enrollment_activation",
            resourceId: row.id,
            details: {
              scope: label,
              tokenId: row.tokenId,
              deviceKeyThumbprint: row.deviceKeyThumbprint,
              change: ConsoleChangeFields.changeDetail("enrollment_activation", { fields: ["revokedAt"] }),
            },
            ipAddress,
          })),
        ),
      )
    }
    if (label !== "single") {
      await tx.insert(auditTrailTable).values(
        await signAuditRow({
          tenantId: input.tenantId,
          actorId: input.actorAuditId,
          actorEmail: input.actorEmail,
          action: "enrollment_activation_bulk_revoke",
          resource: "enrollment_activation",
          resourceId: input.scope.kind === "token" ? input.scope.tokenId : null,
          details: {
            scope: label,
            revoked: revoked.length,
            registrationsRevoked: registrations.length,
            userKeysRevoked: userKeys.length,
            change: ConsoleChangeFields.changeDetail("enrollment_activation", { fields: ["revokedAt"] }),
          },
          ipAddress,
        }),
      )
    }
    return { revokedIds: ids, registrationsRevoked: registrations.length, userKeysRevoked: userKeys.length }
  })
}
