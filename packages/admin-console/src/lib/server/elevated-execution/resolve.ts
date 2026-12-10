import { nowMs } from "@vindcom/admin-console-core/clock"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { logger } from "#lib/server/server-logger.ts"
import { callerDevice, databaseDeviceFacts, proofOf, type DeviceFacts, type ProvedEnrollment } from "./device"
import { loadEntries } from "./entries"

export type ElevatedExecutionRequest = {
  readonly tenantId: string
  readonly subject: string
  readonly userId: string | null
  readonly roleIds: readonly string[]
  readonly enrollment: ProvedEnrollment | undefined
  readonly reportedHostname: string | null
}

export type ResolvedElevatedExecution = {
  readonly managed: ElevatedExecution.Managed
  readonly decidedBy: string | null
  readonly activationId: string | null
  readonly etagPart: string
}

export type ElevatedExecutionSources = {
  readonly entries: (tenantId: string) => Promise<readonly ElevatedExecution.Entry[]>
  readonly device: DeviceFacts
  readonly now: () => Date
}

const databaseSources: ElevatedExecutionSources = {
  entries: loadEntries,
  device: databaseDeviceFacts,
  now: () => new Date(nowMs()),
}

export function elevatedExecutionEtagPart(
  managed: ElevatedExecution.Managed,
  decidedBy: string | null,
  activationId: string | null,
): string {
  return [
    "elevated",
    managed.mode,
    managed.privilegeEscalation,
    managed.boundTo.subject,
    managed.boundTo.deviceKeyThumbprint ?? "none",
    activationId ?? "none",
    decidedBy ?? "default",
  ].join(":")
}

function settled(
  mode: ElevatedExecution.Mode,
  request: ElevatedExecutionRequest,
  keyThumbprint: string | null,
  decidedBy: string | null,
  activationId: string | null,
): ResolvedElevatedExecution {
  const managed = ElevatedExecution.managed(mode, request.subject, keyThumbprint)
  return { managed, decidedBy, activationId, etagPart: elevatedExecutionEtagPart(managed, decidedBy, activationId) }
}

export async function resolveElevatedExecution(
  request: ElevatedExecutionRequest,
  sources: ElevatedExecutionSources = databaseSources,
): Promise<ResolvedElevatedExecution> {
  const proof = proofOf(request.enrollment)
  try {
    const now = sources.now()
    const [entries, device] = await Promise.all([
      sources.entries(request.tenantId),
      callerDevice(request.tenantId, proof.activationId, request.reportedHostname, now, sources.device),
    ])
    const caller: ElevatedExecution.Caller = { userId: request.userId, roleIds: request.roleIds, device }
    const resolution = ElevatedExecution.resolve(entries, caller, now)
    return settled(resolution.mode, request, proof.keyThumbprint, resolution.decidedBy, proof.activationId)
  } catch (error) {
    logger.error("elevated execution could not be resolved; delivering refuse", {
      error: error instanceof Error ? error.name : typeof error,
    })
    return settled("refuse", request, proof.keyThumbprint, null, proof.activationId)
  }
}
