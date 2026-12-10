import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import {
  deviceSecretMatches,
  generateDeviceCredential,
  hashDeviceSecret,
  invalidDeviceCredentialError,
  type DeviceCredential,
} from "#lib/server/device-credential.ts"

export interface RegistrationInput {
  tenantId: string
  userId: string
  hostname: string
  rawHostname: string
  agentVersion: string
  engineVersion?: string | null
  configStatus?: string | null
  configContract?: number | null
  execution?: ElevatedExecution.Reported
  agentType: string
  clientId: string | null
  sessionCount: number
  uptimeSeconds: number
  machineUpn: string | undefined
  upnMismatch: boolean
  now: Date
  credential?: DeviceCredential | null
  activationId?: string | null
}

export interface RegistrationOutcome {
  agentId: string | null
  revokedAt: Date | null
  device: DeviceCredential | null
}

type Existing = {
  id: string
  machineUpn: string | null
  revokedAt: Date | null
  enrollmentActivationId?: string | null
}

type DeviceRow = Existing & { userId: string; deviceSecretHash: string | null }

type HostRow = Existing & { deviceId: string | null; agentType: string }

type Executor = ReturnType<typeof db>

type Tx = Parameters<Parameters<Executor["transaction"]>[0]>[0]

const ENROLMENT_LOCK_NAMESPACE = 203

async function findByDeviceId(tenantId: string, deviceId: string): Promise<DeviceRow | undefined> {
  const [row] = await db()
    .select({
      id: agentRegistrationTable.id,
      userId: agentRegistrationTable.userId,
      machineUpn: agentRegistrationTable.machineUpn,
      revokedAt: agentRegistrationTable.revokedAt,
      deviceSecretHash: agentRegistrationTable.deviceSecretHash,
      enrollmentActivationId: agentRegistrationTable.enrollmentActivationId,
    })
    .from(agentRegistrationTable)
    .where(and(eq(agentRegistrationTable.tenantId, tenantId), eq(agentRegistrationTable.deviceId, deviceId)))
    .limit(1)
  return row
}

async function findHostRegistrations(tx: Tx, input: RegistrationInput): Promise<HostRow[]> {
  const hostnames = [...new Set([input.hostname, input.rawHostname])]
  return tx
    .select({
      id: agentRegistrationTable.id,
      machineUpn: agentRegistrationTable.machineUpn,
      revokedAt: agentRegistrationTable.revokedAt,
      deviceId: agentRegistrationTable.deviceId,
      agentType: agentRegistrationTable.agentType,
      enrollmentActivationId: agentRegistrationTable.enrollmentActivationId,
    })
    .from(agentRegistrationTable)
    .where(
      and(
        eq(agentRegistrationTable.tenantId, input.tenantId),
        eq(agentRegistrationTable.userId, input.userId),
        inArray(agentRegistrationTable.hostname, hostnames),
        ne(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
      ),
    )
}

function executionColumns(execution: ElevatedExecution.Reported | undefined, now: Date) {
  return execution === undefined
    ? { executionElevated: null, executionKinds: null, executionReportedAt: null }
    : { executionElevated: execution.elevated, executionKinds: [...execution.kinds], executionReportedAt: now }
}

function refreshedFields(input: RegistrationInput, machineUpn: string | null) {
  return {
    hostname: input.hostname,
    agentVersion: input.agentVersion,
    engineVersion: input.engineVersion ?? null,
    configStatus: input.configStatus ?? null,
    configContract: input.configContract ?? null,
    ...executionColumns(input.execution, input.now),
    agentType: input.agentType,
    clientId: input.clientId,
    sessionCount: input.sessionCount,
    uptimeSeconds: input.uptimeSeconds,
    machineUpn: input.machineUpn ?? machineUpn,
    upnMismatch: input.upnMismatch,
    lastHeartbeatAt: input.now,
  }
}

async function touchRevoked(
  executor: Executor | Tx,
  existing: Existing,
  input: RegistrationInput,
): Promise<RegistrationOutcome> {
  await executor
    .update(agentRegistrationTable)
    .set({ lastHeartbeatAt: input.now })
    .where(eq(agentRegistrationTable.id, existing.id))
  return { agentId: existing.id, revokedAt: existing.revokedAt, device: null }
}

async function refresh(existing: Existing, input: RegistrationInput): Promise<RegistrationOutcome> {
  if (existing.revokedAt) return touchRevoked(db(), existing, input)
  await db()
    .update(agentRegistrationTable)
    .set(refreshedFields(input, existing.machineUpn))
    .where(eq(agentRegistrationTable.id, existing.id))
  return { agentId: existing.id, revokedAt: null, device: null }
}

async function lockEnrolment(tx: Tx, input: RegistrationInput): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.tenantId}:${input.userId}`}, ${ENROLMENT_LOCK_NAMESPACE}))`,
  )
}

function boundActivation(row: Existing): string | null {
  return row.enrollmentActivationId ?? null
}

function belongsToOtherEnrolment(row: Existing, activationId: string | null): boolean {
  const bound = boundActivation(row)
  return activationId !== null && bound !== null && bound !== activationId
}

function refusesCaller(row: Existing, activationId: string | null): boolean {
  return row.revokedAt !== null && !belongsToOtherEnrolment(row, activationId)
}

function reusableRegistration(rows: readonly HostRow[], input: RegistrationInput): HostRow | undefined {
  const activationId = input.activationId ?? null
  const live = rows.filter((row) => row.revokedAt === null)
  const own = activationId === null ? undefined : live.find((row) => boundActivation(row) === activationId)
  if (own) return own
  const unbound = live.filter((row) => boundActivation(row) === null)
  return unbound.find((row) => row.deviceId === null) ?? unbound.find((row) => row.agentType === input.agentType)
}

async function enrolLocked(tx: Tx, input: RegistrationInput): Promise<RegistrationOutcome> {
  await lockEnrolment(tx, input)
  const activationId = input.activationId ?? null
  const hostRows = await findHostRegistrations(tx, input)
  const revoked = hostRows.find((row) => refusesCaller(row, activationId))
  if (revoked) return touchRevoked(tx, revoked, input)

  const device = generateDeviceCredential()
  const credentialFields = { deviceId: device.id, deviceSecretHash: hashDeviceSecret(device.secret) }
  const reusable = reusableRegistration(hostRows, input)
  if (reusable) {
    await tx
      .update(agentRegistrationTable)
      .set({ ...refreshedFields(input, reusable.machineUpn), ...credentialFields })
      .where(eq(agentRegistrationTable.id, reusable.id))
    return { agentId: reusable.id, revokedAt: null, device }
  }

  const [inserted] = await tx
    .insert(agentRegistrationTable)
    .values({
      tenantId: input.tenantId,
      userId: input.userId,
      ...refreshedFields(input, null),
      ...credentialFields,
      enrollmentActivationId: activationId,
    })
    .returning({ id: agentRegistrationTable.id })
  return inserted ? { agentId: inserted.id, revokedAt: null, device } : { agentId: null, revokedAt: null, device: null }
}

async function enrol(input: RegistrationInput): Promise<RegistrationOutcome> {
  return db().transaction((tx) => enrolLocked(tx, input))
}

export async function upsertAgentRegistration(input: RegistrationInput): Promise<RegistrationOutcome> {
  if (input.credential) {
    const existing = await findByDeviceId(input.tenantId, input.credential.id)
    if (existing && existing.userId === input.userId) {
      if (!deviceSecretMatches(input.credential.secret, existing.deviceSecretHash)) {
        throw invalidDeviceCredentialError()
      }
      if (!belongsToOtherEnrolment(existing, input.activationId ?? null)) return refresh(existing, input)
    }
  }
  return enrol(input)
}

export const STALE_AGENT_REGISTRATION_HOURS = 48

export function staleRegistrationFilter(cutoff: Date) {
  return and(
    ne(agentRegistrationTable.agentType, INTEGRATION_AGENT_TYPE),
    isNull(agentRegistrationTable.revokedAt),
    or(
      and(isNotNull(agentRegistrationTable.lastHeartbeatAt), lt(agentRegistrationTable.lastHeartbeatAt, cutoff)),
      and(isNull(agentRegistrationTable.lastHeartbeatAt), lt(agentRegistrationTable.updatedAt, cutoff)),
    ),
  )
}

export async function deleteStaleAgentRegistrations(now: Date = new Date(nowMs())): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AGENT_REGISTRATION_HOURS * 3600_000)
  const deleted = await db()
    .delete(agentRegistrationTable)
    .where(staleRegistrationFilter(cutoff))
    .returning({ id: agentRegistrationTable.id })
  return deleted.length
}
