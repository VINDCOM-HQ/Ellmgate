import { withTenantDbTransaction } from "#db"
import { auditTrailTable } from "#schema"
import { AuditReport } from "@vindcom/platform-core/device-api/audit-report"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { signAuditRows } from "#lib/server/audit-signing.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { AuditTrailRow } from "#lib/server/agent-audit.ts"
import { SEQUENCE_RESOURCE } from "#lib/server/agent-audit-sequences.ts"
import { KEY_CHANGED_ACTION, type DeviceAuditActor } from "#lib/server/device-audit-ingest.ts"
import {
  lockDeviceChain,
  saveDeviceChain,
  type DeviceChainFinding,
  type DeviceChainKey,
  type DeviceChainState,
  type DeviceChainUpdate,
} from "#lib/server/device-audit-chain.ts"

export const OS_LOG_REPORT_ACTION = "agent.audit.os_log_report"
export const REPORT_GAP_ACTION = "agent.audit.report_gap"
export const REPORT_UNVERIFIED_ACTION = "agent.audit.report_unverified"

export type DeviceAuditReportOutcome = { readonly recorded: boolean }

export type ReportSignature = "verified" | "missing" | "invalid"

type ReportFinding = {
  readonly kind: DeviceChainFinding
  readonly action: string
  readonly details: Record<string, unknown>
}

type Delivered = AuditReport.Body & {
  readonly firstSequence: number
  readonly lastSequence: number
  readonly head: string
}

function isDelivered(body: AuditReport.Body): body is Delivered {
  return body.records > 0 && body.firstSequence !== null && body.lastSequence !== null && body.head !== null
}

export function reportSignature(body: AuditReport.Body): ReportSignature {
  if (body.signature === undefined) return "missing"
  const text = AuditReport.signedText(body)
  if (text === null || body.key === null) return "invalid"
  return DeviceAuditRecord.signatureHolds(text, body.signature, body.key) ? "verified" : "invalid"
}

function isContinuous(chain: DeviceChainState, body: Delivered): boolean {
  if (chain.lastSequence === null) return true
  return body.firstSequence === chain.lastSequence + 1 && body.prev === chain.lastHash
}

function keyChanged(chain: DeviceChainState, body: Delivered): boolean {
  return chain.publicKey !== null && body.key !== chain.publicKey
}

function scopeOf(actor: DeviceAuditActor) {
  return { caller: actor.deviceScope.caller, enrollment: actor.deviceScope.enrollment }
}

function unverifiedFinding(actor: DeviceAuditActor, body: Delivered, signature: ReportSignature): ReportFinding {
  return {
    kind: "report_unverified",
    action: REPORT_UNVERIFIED_ACTION,
    details: {
      deviceId: body.deviceId,
      agentType: body.agentType,
      firstSequence: body.firstSequence,
      lastSequence: body.lastSequence,
      records: body.records,
      signature,
      ...scopeOf(actor),
    },
  }
}

function keyChangedFinding(actor: DeviceAuditActor, body: Delivered): ReportFinding {
  return {
    kind: "key_changed",
    action: KEY_CHANGED_ACTION,
    details: { deviceId: body.deviceId, agentType: body.agentType, sequences: [body.firstSequence], ...scopeOf(actor) },
  }
}

function gapFinding(actor: DeviceAuditActor, chain: DeviceChainState, body: Delivered): ReportFinding {
  return {
    kind: "report_gap",
    action: REPORT_GAP_ACTION,
    details: {
      deviceId: body.deviceId,
      agentType: body.agentType,
      expectedSequence: (chain.lastSequence ?? -1) + 1,
      firstSequence: body.firstSequence,
      ...scopeOf(actor),
    },
  }
}

function auditRow(actor: DeviceAuditActor, action: string, details: Record<string, unknown>, now: Date): AuditTrailRow {
  return {
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    actorEmail: actor.actorEmail || undefined,
    action,
    resource: SEQUENCE_RESOURCE,
    resourceId: undefined,
    details,
    createdAt: now,
  }
}

function reportRow(actor: DeviceAuditActor, body: Delivered, now: Date): AuditTrailRow {
  return auditRow(
    actor,
    OS_LOG_REPORT_ACTION,
    {
      deviceId: body.deviceId,
      agentType: body.agentType,
      firstSequence: body.firstSequence,
      lastSequence: body.lastSequence,
      records: body.records,
      integrityAlerts: body.integrityAlerts,
      head: body.head,
      signature: "verified",
      ...scopeOf(actor),
    },
    now,
  )
}

function livenessUpdate(actor: DeviceAuditActor, body: AuditReport.Body, chain: DeviceChainState, now: Date) {
  const update: DeviceChainUpdate = {
    actorId: actor.actorId,
    agentType: body.agentType,
    delivery: "reports",
    lastSequence: chain.lastSequence,
    lastHash: chain.lastHash,
    publicKey: chain.publicKey,
    reportedRecords: chain.reportedRecords,
    integrityAlerts: chain.integrityAlerts,
    findings: chain.findings,
    lastReportAt: now,
  }
  return update
}

function withFindings(
  base: DeviceChainUpdate,
  chain: DeviceChainState,
  findings: readonly ReportFinding[],
  now: Date,
): DeviceChainUpdate {
  const last = findings.at(-1)
  return {
    ...base,
    findings: chain.findings + findings.length,
    ...(last ? { lastFinding: last.kind, lastFindingAt: now } : {}),
  }
}

function recordedUpdate(base: DeviceChainUpdate, chain: DeviceChainState, body: Delivered): DeviceChainUpdate {
  return {
    ...base,
    lastSequence: body.lastSequence,
    lastHash: body.head,
    publicKey: chain.publicKey ?? body.key,
    reportedRecords: chain.reportedRecords + body.records,
    integrityAlerts: chain.integrityAlerts + body.integrityAlerts,
  }
}

function refusedFinding(
  actor: DeviceAuditActor,
  chain: DeviceChainState,
  body: Delivered,
  signature: ReportSignature,
): ReportFinding | null {
  if (signature !== "verified") return unverifiedFinding(actor, body, signature)
  if (keyChanged(chain, body)) return keyChangedFinding(actor, body)
  return null
}

function isReplay(chain: DeviceChainState, body: Delivered): boolean {
  return chain.lastSequence !== null && body.lastSequence <= chain.lastSequence
}

export async function recordDeviceAuditReport(
  actor: DeviceAuditActor,
  body: AuditReport.Body,
  now: Date = new Date(),
): Promise<DeviceAuditReportOutcome> {
  const key: DeviceChainKey = { tenantId: actor.tenantId, deviceId: body.deviceId, scope: actor.deviceScope }
  return withTenantDbTransaction(actor.tenantId, async (tx) => {
    const chain = await lockDeviceChain(tx, key, {
      actorId: actor.actorId,
      agentType: body.agentType,
      delivery: "reports",
    })
    const liveness = livenessUpdate(actor, body, chain, now)
    if (!isDelivered(body)) {
      await saveDeviceChain(tx, key, liveness, now)
      return { recorded: false }
    }
    const refused = refusedFinding(actor, chain, body, reportSignature(body))
    if (refused) {
      logger.warn("audit report: device OS log report was not trusted to move the chain", {
        tenantId: actor.tenantId,
        deviceId: body.deviceId,
        finding: refused.kind,
      })
      await tx.insert(auditTrailTable).values(await signAuditRows([auditRow(actor, refused.action, refused.details, now)]))
      await saveDeviceChain(tx, key, withFindings(liveness, chain, [refused], now), now)
      return { recorded: false }
    }
    if (isReplay(chain, body)) {
      await saveDeviceChain(tx, key, liveness, now)
      return { recorded: false }
    }
    const findings = isContinuous(chain, body) ? [] : [gapFinding(actor, chain, body)]
    if (findings.length > 0) {
      logger.warn("audit report: device OS log report does not continue the recorded chain", {
        tenantId: actor.tenantId,
        deviceId: body.deviceId,
        findings: findings.map((finding) => finding.kind),
      })
    }
    const rows = [
      ...findings.map((finding) => auditRow(actor, finding.action, finding.details, now)),
      reportRow(actor, body, now),
    ]
    await tx.insert(auditTrailTable).values(await signAuditRows(rows))
    await saveDeviceChain(tx, key, withFindings(recordedUpdate(liveness, chain, body), chain, findings, now), now)
    return { recorded: true }
  })
}
