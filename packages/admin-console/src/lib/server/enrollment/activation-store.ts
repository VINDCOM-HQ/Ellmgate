import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq } from "drizzle-orm"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { db } from "#db"
import { agentRegistrationTable, auditTrailTable, enrollmentActivationTable } from "#schema"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import { ENROLLMENT_AUDIT_ACTOR_EMAIL } from "./enrollment-repository"
import { reserveNonce } from "./nonce-store"
import { systemActor } from "./user-key-audit"
import { revokeKeysOfActivationsInTx } from "./user-key-revocation"
import { BOT_REPLICA_SCOPE } from "./fleet-scope"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import type { DeviceActivation, DeviceProofDeps } from "./device-proof"
import { signAuditRow } from "#lib/server/audit-signing.ts"

const MAX_ADDRESS_LENGTH = 45

export async function findDeviceActivation(enrollmentId: string): Promise<DeviceActivation | null> {
  const [row] = await db()
    .select({
      id: enrollmentActivationTable.id,
      tenantId: enrollmentActivationTable.tenantId,
      status: enrollmentActivationTable.status,
      deviceKeyPub: enrollmentActivationTable.deviceKeyPub,
      deviceKeyThumbprint: enrollmentActivationTable.deviceKeyThumbprint,
      revokedAt: enrollmentActivationTable.revokedAt,
      makThumbprint: enrollmentActivationTable.makThumbprint,
      scope: enrollmentActivationTable.scope,
    })
    .from(enrollmentActivationTable)
    .where(eq(enrollmentActivationTable.id, enrollmentId))
    .limit(1)
  return row ?? null
}

export function deviceProofDeps(): DeviceProofDeps {
  return {
    now: () => new Date(nowMs()),
    findActivation: findDeviceActivation,
    reserveNonce: (enrollmentId, nonce) =>
      reserveNonce("device", `${enrollmentId}:${nonce}`, EnrollmentProtocol.NONCE_TTL_SECONDS),
  }
}

export async function bindRegistrationToActivation(input: {
  readonly agentId: string
  readonly tenantId: string
  readonly activationId: string
  readonly userKeyId: string | null
  readonly now: Date
}): Promise<void> {
  await db().transaction(async (tx) => {
    await tx
      .update(agentRegistrationTable)
      .set({ enrollmentActivationId: input.activationId, enrollmentUserKeyId: input.userKeyId })
      .where(and(eq(agentRegistrationTable.id, input.agentId), eq(agentRegistrationTable.tenantId, input.tenantId)))
    await tx
      .update(enrollmentActivationTable)
      .set({ lastHeartbeatAt: input.now })
      .where(
        and(
          eq(enrollmentActivationTable.id, input.activationId),
          eq(enrollmentActivationTable.tenantId, input.tenantId),
          eq(enrollmentActivationTable.status, "active"),
        ),
      )
  })
}

type StoreTx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

async function botConsoleIfPresent() {
  try {
    const { loadBotHostConsole } = await import("#lib/server/enterprise/loaders/bot-host.ts")
    return await loadBotHostConsole()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) return null
    throw error
  }
}

async function revokeBotReplica(
  tx: StoreTx,
  input: { readonly tenantId: string; readonly activationId: string; readonly now: Date },
): Promise<void> {
  const botConsole = await botConsoleIfPresent()
  if (botConsole) await botConsole.revokeReplicaForActivation(tx, input)
}

export async function markUnenrolled(input: {
  readonly activation: DeviceActivation
  readonly clientAddress: string
  readonly now: Date
}): Promise<"unenrolled" | "revoked"> {
  return db().transaction(async (tx) => {
    const [updated] = await tx
      .update(enrollmentActivationTable)
      .set({ status: "unenrolled", unenrolledAt: input.now })
      .where(
        and(
          eq(enrollmentActivationTable.id, input.activation.id),
          eq(enrollmentActivationTable.tenantId, input.activation.tenantId),
          eq(enrollmentActivationTable.status, "active"),
        ),
      )
      .returning({ id: enrollmentActivationTable.id })
    if (!updated) {
      const [current] = await tx
        .select({ status: enrollmentActivationTable.status })
        .from(enrollmentActivationTable)
        .where(eq(enrollmentActivationTable.id, input.activation.id))
        .limit(1)
      return current?.status === "revoked" ? "revoked" : "unenrolled"
    }
    await tx.insert(auditTrailTable).values(
      await signAuditRow({
        tenantId: input.activation.tenantId,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        actorEmail: ENROLLMENT_AUDIT_ACTOR_EMAIL,
        action: "enrollment_unenroll",
        resource: "enrollment_activation",
        resourceId: input.activation.id,
        details: { deviceKeyThumbprint: input.activation.deviceKeyThumbprint },
        ipAddress: input.clientAddress.slice(0, MAX_ADDRESS_LENGTH),
      }),
    )
    if (input.activation.scope === BOT_REPLICA_SCOPE) {
      await revokeBotReplica(tx, {
        tenantId: input.activation.tenantId,
        activationId: input.activation.id,
        now: input.now,
      })
    }
    await revokeKeysOfActivationsInTx(tx, {
      tenantId: input.activation.tenantId,
      activationIds: [input.activation.id],
      reason: "machine_unenrolled",
      actor: systemActor(input.clientAddress),
      closedBy: null,
      now: input.now,
    })
    return "unenrolled"
  })
}
