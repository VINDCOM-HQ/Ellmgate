import { and, eq, sql } from "drizzle-orm"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { db } from "#db"
import { enrollmentActivationTable } from "#schema"

export type ProvedEnrollment = {
  readonly activation: { readonly id: string; readonly deviceKeyThumbprint: string } | null
  readonly userKey: { readonly key: { readonly activationId: string; readonly keyThumbprint: string } } | null
}

export type EnrollmentProof = {
  readonly activationId: string | null
  readonly keyThumbprint: string | null
}

export type ActivationFacts = {
  readonly id: string
  readonly tokenId: string
  readonly status: string
  readonly hostname: string | null
  readonly makProtection: "tpm" | "software" | null
}

export type DeviceFacts = {
  readonly findActivation: (tenantId: string, activationId: string) => Promise<ActivationFacts | null>
  readonly activeHostnameCount: (tenantId: string, hostname: string) => Promise<number>
  readonly cloneSuspected: (tenantId: string, activationId: string, now: Date) => Promise<boolean>
}

export function proofOf(enrollment: ProvedEnrollment | undefined): EnrollmentProof {
  if (!enrollment) return { activationId: null, keyThumbprint: null }
  if (enrollment.userKey) {
    return { activationId: enrollment.userKey.key.activationId, keyThumbprint: enrollment.userKey.key.keyThumbprint }
  }
  if (enrollment.activation) {
    return { activationId: enrollment.activation.id, keyThumbprint: enrollment.activation.deviceKeyThumbprint }
  }
  return { activationId: null, keyThumbprint: null }
}

async function findActivation(tenantId: string, activationId: string): Promise<ActivationFacts | null> {
  const [row] = await db()
    .select({
      id: enrollmentActivationTable.id,
      tokenId: enrollmentActivationTable.tokenId,
      status: enrollmentActivationTable.status,
      hostname: enrollmentActivationTable.hostname,
      makProtection: enrollmentActivationTable.makProtection,
    })
    .from(enrollmentActivationTable)
    .where(and(eq(enrollmentActivationTable.id, activationId), eq(enrollmentActivationTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

async function activeHostnameCount(tenantId: string, hostname: string): Promise<number> {
  const [row] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(enrollmentActivationTable)
    .where(
      and(
        eq(enrollmentActivationTable.tenantId, tenantId),
        eq(enrollmentActivationTable.status, "active"),
        sql`lower(${enrollmentActivationTable.hostname}) = lower(${hostname})`,
      ),
    )
  return Number(row?.count ?? 0)
}

async function cloneSuspected(tenantId: string, activationId: string, now: Date): Promise<boolean> {
  const { suspectedCloneIds } = await import("#lib/server/enrollment/clone-detection.ts")
  return (await suspectedCloneIds(tenantId, [activationId], now)).has(activationId)
}

export const databaseDeviceFacts: DeviceFacts = { findActivation, activeHostnameCount, cloneSuspected }

export async function callerDevice(
  tenantId: string,
  activationId: string | null,
  reportedHostname: string | null,
  now: Date,
  facts: DeviceFacts = databaseDeviceFacts,
): Promise<ElevatedExecution.CallerDevice | null> {
  if (activationId === null) return null
  const activation = await facts.findActivation(tenantId, activationId)
  if (!activation) return null
  const active = activation.status === "active"
  const [count, suspected] = await Promise.all([
    activation.hostname === null ? Promise.resolve(0) : facts.activeHostnameCount(tenantId, activation.hostname),
    active ? facts.cloneSuspected(tenantId, activation.id, now) : Promise.resolve(false),
  ])
  return {
    activationId: activation.id,
    tokenId: activation.tokenId,
    active,
    hostname: activation.hostname,
    hostnameUnique: active && count === 1,
    reportedHostname,
    makProtection: activation.makProtection,
    cloneSuspected: suspected,
  }
}
