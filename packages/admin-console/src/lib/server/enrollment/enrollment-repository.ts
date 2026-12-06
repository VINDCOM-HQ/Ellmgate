import { and, count, eq, gt, sql } from "drizzle-orm"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { db } from "#db"
import { auditTrailTable, enrollmentActivationTable, enrollmentTokenTable } from "#schema"
import { SYSTEM_AUDIT_ACTOR_ID } from "#lib/server/audit-constants.ts"
import type { ActivateInput, ActivateResult, EnrollmentTokenRecord } from "./enroll-service"
import { uniqueViolation } from "./pg-errors"
import type { BotHostReplicaAttachInput } from "@vindcom/platform-core/enterprise-contracts/bot-host"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import { getEffectiveLicenseContext, getFeatureAccess } from "#lib/server/license-features.ts"

export const ENROLLMENT_AUDIT_ACTOR_EMAIL = "system:enrollment"
const HOUR_MS = 3_600_000
const MAX_ADDRESS_LENGTH = 45

type Refusal = Extract<ActivateResult, { ok: false }>["reason"]

export async function findEnrollmentToken(tokenId: string): Promise<EnrollmentTokenRecord | null> {
  const [row] = await db()
    .select({
      id: enrollmentTokenTable.id,
      tenantId: enrollmentTokenTable.tenantId,
      tokenClass: enrollmentTokenTable.tokenClass,
      enrollmentKeyEnc: enrollmentTokenTable.enrollmentKeyEnc,
      revoked: enrollmentTokenTable.revoked,
      expiresAt: enrollmentTokenTable.expiresAt,
      maxActivations: enrollmentTokenTable.maxActivations,
      activationCount: enrollmentTokenTable.activationCount,
      makRequirement: enrollmentTokenTable.makRequirement,
    })
    .from(enrollmentTokenTable)
    .where(eq(enrollmentTokenTable.id, tokenId))
    .limit(1)
  return row ?? null
}

function refusalFor(
  token: typeof enrollmentTokenTable.$inferSelect,
  now: Date,
  activationsLastHour: number,
): Refusal | null {
  if (token.revoked) return "revoked"
  if (!token.expiresAt || token.expiresAt.getTime() <= now.getTime()) return "expired"
  if (token.activationCount >= token.maxActivations) return "exhausted"
  if (token.hourlyCap !== null && activationsLastHour >= token.hourlyCap) return "hourly_cap"
  return null
}

export function crossesUsageAlert(token: { maxActivations: number; usageAlertedAt: Date | null }, next: number) {
  if (token.usageAlertedAt || token.maxActivations <= 1) return false
  return next * 100 >= token.maxActivations * EnrollmentProtocol.USAGE_ALERT_PERCENT
}

const MAK_UNIQUE_INDEX = "enrollment_activation_mak_idx"

export async function makThumbprintInUse(thumbprint: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: enrollmentActivationTable.id })
    .from(enrollmentActivationTable)
    .where(eq(enrollmentActivationTable.makThumbprint, thumbprint))
    .limit(1)
  return row !== undefined
}

class ActivationRefused extends Error {
  constructor(readonly reason: Refusal) {
    super(reason)
    this.name = "ActivationRefused"
  }
}

type ActivationTx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

async function botConsoleOrRefuse() {
  try {
    const { loadBotHostConsole } = await import("#lib/server/enterprise/loaders/bot-host.ts")
    return await loadBotHostConsole()
  } catch (error) {
    if (isEnterpriseEditionRequired(error)) throw new ActivationRefused("unknown_token")
    throw error
  }
}

async function attachReplicaOrRefuse(
  tx: ActivationTx,
  botHostId: string | null,
  input: Omit<BotHostReplicaAttachInput, "botHostId">,
): Promise<void> {
  if (!botHostId) throw new ActivationRefused("unknown_token")
  const license = await getEffectiveLicenseContext(input.tenantId, tx)
  if (getFeatureAccess(license, "botHosts") !== "available") throw new ActivationRefused("unknown_token")
  const botConsole = await botConsoleOrRefuse()
  try {
    await botConsole.attachReplica(tx, { ...input, botHostId })
  } catch (error) {
    const refusal = botConsole.replicaRefusal(error)
    if (refusal) throw new ActivationRefused(refusal)
    throw error
  }
}

export function activationScope(tokenClass: string, hasMak: boolean): "machine" | "user" | "bot_replica" | null {
  if (tokenClass === "bot_replica") return "bot_replica"
  if (hasMak || tokenClass === "bulk") return "machine"
  return tokenClass === "link" ? "user" : null
}

export async function activateEnrollment(
  input: ActivateInput,
  activationId: string = crypto.randomUUID(),
): Promise<ActivateResult> {
  try {
    return await db().transaction(async (tx) => {
      const [token] = await tx
        .select()
        .from(enrollmentTokenTable)
        .where(and(eq(enrollmentTokenTable.id, input.tokenId), eq(enrollmentTokenTable.tenantId, input.tenantId)))
        .for("update")
        .limit(1)
      if (!token) throw new ActivationRefused("unknown_token")

      const [recent] = await tx
        .select({ value: count() })
        .from(enrollmentActivationTable)
        .where(
          and(
            eq(enrollmentActivationTable.tokenId, token.id),
            gt(enrollmentActivationTable.createdAt, new Date(input.now.getTime() - HOUR_MS)),
          ),
        )
      const refused = refusalFor(token, input.now, Number(recent?.value ?? 0))
      if (refused) throw new ActivationRefused(refused)

      const [activation] = await tx
        .insert(enrollmentActivationTable)
        .values({
          id: activationId,
          tenantId: token.tenantId,
          tokenId: token.id,
          status: "active",
          deviceKeyPub: input.deviceKeyPub,
          deviceKeyThumbprint: input.deviceKeyThumbprint,
          hostname: input.reported?.hostname ?? null,
          platform: input.reported?.platform ?? null,
          arch: input.reported?.arch ?? null,
          agentVersion: input.reported?.agentVersion ?? null,
          ipAddress: input.clientAddress.slice(0, MAX_ADDRESS_LENGTH),
          scope: activationScope(token.tokenClass, input.mak !== null),
          ...(input.mak
            ? {
                makPub: input.mak.pub,
                makThumbprint: input.mak.thumbprint,
                makProtection: input.mak.protection,
                makRegisteredAt: input.now,
              }
            : {}),
          createdAt: input.now,
        })
        .returning({ id: enrollmentActivationTable.id })
      if (!activation) throw new Error("Activation insert returned no row")
      if (token.tokenClass === "bot_replica") {
        await attachReplicaOrRefuse(tx, token.botHostId, {
          tenantId: token.tenantId,
          activationId: activation.id,
          keyPub: input.deviceKeyPub,
          keyThumbprint: input.deviceKeyThumbprint,
          hostname: input.reported?.hostname ?? null,
          clientAddress: input.clientAddress,
          now: input.now,
        })
      }

      const nextCount = token.activationCount + 1
      const usageAlert = token.tokenClass === "bulk" && crossesUsageAlert(token, nextCount)
      await tx
        .update(enrollmentTokenTable)
        .set({
          activationCount: sql`${enrollmentTokenTable.activationCount} + 1`,
          ...(usageAlert ? { usageAlertedAt: input.now } : {}),
        })
        .where(eq(enrollmentTokenTable.id, token.id))

      const ipAddress = input.clientAddress.slice(0, MAX_ADDRESS_LENGTH)
      await tx.insert(auditTrailTable).values(
        await signAuditRow({
          tenantId: token.tenantId,
          actorId: SYSTEM_AUDIT_ACTOR_ID,
          actorEmail: ENROLLMENT_AUDIT_ACTOR_EMAIL,
          action: "enrollment_activate",
          resource: "enrollment_activation",
          resourceId: activation.id,
          details: {
            tokenId: token.id,
            tokenClass: token.tokenClass,
            deviceKeyThumbprint: input.deviceKeyThumbprint,
            reportedHostname: input.reported?.hostname ?? null,
            reportedPlatform: input.reported?.platform ?? null,
            activationCount: nextCount,
            makThumbprint: input.mak?.thumbprint ?? null,
            makProtection: input.mak?.protection ?? null,
          },
          ipAddress,
        }),
      )
      if (usageAlert) {
        await tx.insert(auditTrailTable).values(
          await signAuditRow({
            tenantId: token.tenantId,
            actorId: SYSTEM_AUDIT_ACTOR_ID,
            actorEmail: ENROLLMENT_AUDIT_ACTOR_EMAIL,
            action: "enrollment_token_usage_alert",
            resource: "enrollment_token",
            resourceId: token.id,
            details: {
              activationCount: nextCount,
              maxActivations: token.maxActivations,
              thresholdPercent: EnrollmentProtocol.USAGE_ALERT_PERCENT,
            },
            ipAddress,
          }),
        )
      }
      return { ok: true as const, activationId: activation.id, usageAlert }
    })
  } catch (error) {
    if (error instanceof ActivationRefused) return { ok: false, reason: error.reason }
    const violation = uniqueViolation(error)
    if (violation) {
      return { ok: false, reason: violation.constraint === MAK_UNIQUE_INDEX ? "mak_reused" : "duplicate_device_key" }
    }
    throw error
  }
}

export async function recordEnrollmentFailure(input: {
  readonly tenantId: string
  readonly tokenId: string
  readonly reason: string
  readonly clientAddress: string
}): Promise<void> {
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId: input.tenantId,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        actorEmail: ENROLLMENT_AUDIT_ACTOR_EMAIL,
        action: "enrollment_activate_failed",
        resource: "enrollment_token",
        resourceId: input.tokenId,
        details: { reason: input.reason },
        ipAddress: input.clientAddress.slice(0, MAX_ADDRESS_LENGTH),
      }),
    )
}
