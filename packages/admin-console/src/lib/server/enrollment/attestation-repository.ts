import { and, eq, ne } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { auditTrailTable, enrollmentActivationTable, enrollmentUserKeyTable } from "#schema"
import type { AttestPersistInput, AttestPersistResult } from "./machine-attestation-service"
import { auditRow, systemActor } from "./user-key-audit"
import type { Tx } from "./user-key-repository"
import { uniqueViolation } from "./pg-errors"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const MAK_UNIQUE_INDEX = "enrollment_activation_mak_idx"

export async function makInUseElsewhere(thumbprint: string, activationId: string): Promise<boolean> {
  const a = enrollmentActivationTable
  const [row] = await db()
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.makThumbprint, thumbprint), ne(a.id, activationId)))
    .limit(1)
  return row !== undefined
}

async function downgradeAttestedKeys(tx: Tx, input: AttestPersistInput): Promise<number> {
  const t = enrollmentUserKeyTable
  const rows = await tx
    .update(t)
    .set({ binding: "asserted", attestedAt: null })
    .where(
      and(
        eq(t.tenantId, input.tenantId),
        eq(t.activationId, input.activationId),
        eq(t.status, "active"),
        eq(t.binding, "machine_attested"),
      ),
    )
    .returning({ id: t.id })
  return rows.length
}

async function storeMak(tx: Tx, input: AttestPersistInput): Promise<void> {
  const a = enrollmentActivationTable
  await tx
    .update(a)
    .set({
      makPub: input.makPub,
      makThumbprint: input.makThumbprint,
      makProtection: input.protection,
      makRegisteredAt: input.now,
      scope: "machine",
    })
    .where(and(eq(a.id, input.activationId), eq(a.tenantId, input.tenantId)))
}

export async function persistMachineAttestation(input: AttestPersistInput): Promise<AttestPersistResult> {
  try {
    return await withTenantDbTransaction(input.tenantId, async (tx): Promise<AttestPersistResult> => {
      const a = enrollmentActivationTable
      const [current] = await tx
        .select({ status: a.status, makThumbprint: a.makThumbprint, makRegisteredAt: a.makRegisteredAt })
        .from(a)
        .where(and(eq(a.id, input.activationId), eq(a.tenantId, input.tenantId)))
        .for("update")
        .limit(1)
      if (!current || current.status !== "active") return { ok: false, reason: "activation_inactive" }
      if (current.makThumbprint === input.makThumbprint && current.makRegisteredAt) {
        return { ok: true, registeredAt: current.makRegisteredAt, replaced: false }
      }
      if (current.makThumbprint && !input.replace) return { ok: false, reason: "mak_already_registered" }
      const replacing = current.makThumbprint !== null
      await storeMak(tx, input)
      const downgraded = replacing ? await downgradeAttestedKeys(tx, input) : 0
      await tx.insert(auditTrailTable).values(
        await signAuditRow(
          auditRow({
            tenantId: input.tenantId,
            actor: systemActor(input.clientAddress),
            action: replacing ? "enrollment_mak_replace" : "enrollment_mak_register",
            resource: "enrollment_activation",
            resourceId: input.activationId,
            details: {
              makThumbprint: input.makThumbprint,
              makProtection: input.protection,
              reportedProtection: true,
              ...(replacing ? { previousMakThumbprint: current.makThumbprint, userKeysDowngraded: downgraded } : {}),
            },
          }),
        ),
      )
      return { ok: true, registeredAt: input.now, replaced: replacing }
    })
  } catch (error) {
    if (uniqueViolation(error)?.constraint === MAK_UNIQUE_INDEX) return { ok: false, reason: "mak_reused" }
    throw error
  }
}
