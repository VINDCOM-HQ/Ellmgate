import { withTenantDbTransaction } from "#db"
import { auditTrailTable } from "#schema"
import { AgentAuditBatch } from "@vindcom/enterprise-core/audit/agent-audit-batch"
import { reduceDeviceEvent, type StoredDeviceEvent } from "@vindcom/enterprise-core/audit/edition-detail"
import type { AuditEvent } from "@vindcom/enterprise-core/audit/event-schema"
import type { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import { signAuditRows } from "#lib/server/audit-signing.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  buildAuditRows,
  hasWithheldDetail,
  type AuditActorContext,
  type AuditTrailRow,
  type DeviceAuditRowEntry,
  type DeviceRecordDetail,
} from "#lib/server/agent-audit.ts"
import { deviceBoundCaller, sequenceHistory } from "#lib/server/agent-audit-history.ts"
import {
  buildSequenceRows,
  sequenceFindings,
  SEQUENCE_RESOURCE,
  type SequenceHistory,
} from "#lib/server/agent-audit-sequences.ts"
import type { DeviceAuditScope } from "#lib/server/agent-audit-binding.ts"
import {
  chainBoundCaller,
  lockDeviceChain,
  saveDeviceChain,
  type ChainWriter,
  type DeviceChainKey,
  type DeviceChainState,
} from "#lib/server/device-audit-chain.ts"
import { planChain, type ChainFinding, type ChainHeadState, type ChainPlan } from "#lib/server/device-audit-verify.ts"

export const CHAIN_BREAK_ACTION = "agent.audit.chain_break"
export const KEY_CHANGED_ACTION = "agent.audit.key_changed"
export const RECORD_INVALID_ACTION = "agent.audit.record_invalid"

const WITHHELD_HOSTNAMES: ReadonlySet<string> = new Set(["", "redacted"])

const FINDING_ACTIONS: Readonly<Record<ChainFinding["kind"], string>> = {
  chain_break: CHAIN_BREAK_ACTION,
  key_changed: KEY_CHANGED_ACTION,
}

export type DeviceAuditActor = AuditActorContext & { readonly deviceScope: DeviceAuditScope }

export type DeviceAuditIngest = {
  readonly actor: DeviceAuditActor
  readonly batch: AgentAuditBatch.Batch
  readonly full: boolean
}

type Planned = {
  readonly rows: readonly AuditTrailRow[]
  readonly dropped: number
}

export async function deviceAuditBoundCaller(tenantId: string, deviceId: string): Promise<string | null> {
  return withTenantDbTransaction(
    tenantId,
    async (tx) => (await deviceBoundCaller(tenantId, deviceId)) ?? (await chainBoundCaller(tx, tenantId, deviceId)),
  )
}

function isIntegrityAlert(event: AuditEvent.Event): boolean {
  return event.category === "config" && event.action === "integrity_failure"
}

function lineIsStorable(event: AuditEvent.Event): boolean {
  return !hasWithheldDetail(event.details) && WITHHELD_HOSTNAMES.has(event.machine.hostname)
}

function verifiedDetail(record: AgentAuditBatch.DeviceRecord, link: string, storeLine: boolean): DeviceRecordDetail {
  return {
    verification: "verified",
    hash: record.hash,
    prev: record.prev,
    key: record.key,
    link,
    ...(storeLine ? { line: record.line } : {}),
  }
}

function envelope(event: StoredDeviceEvent): DeviceAuditRowEntry["event"] {
  return {
    eventId: event.eventId,
    timestamp: event.timestamp,
    category: event.category,
    action: event.action,
    machine: event.machine,
    details: event.details,
  }
}

function summaryEnvelope(summary: AgentAuditBatch.EventSummary): DeviceAuditRowEntry["event"] {
  return { ...summary, timestamp: "", machine: null, details: {} }
}

function entryFor(
  entry: AgentAuditBatch.Normalised,
  index: number,
  plan: ChainPlan,
  full: boolean,
): DeviceAuditRowEntry | null | "invalid" {
  if (entry.kind === "invalid") {
    if (!entry.summary) return "invalid"
    return {
      sequence: entry.sequence,
      event: summaryEnvelope(entry.summary),
      deviceRecord: { verification: "invalid", problem: entry.problem },
    }
  }
  const reduced = reduceDeviceEvent(entry.event, full)
  if (!reduced) return null
  if (entry.kind === "unsigned") {
    return { sequence: entry.sequence, event: envelope(reduced), deviceRecord: { verification: "unsigned" } }
  }
  const link = plan.links.get(index) ?? "unlinked"
  return {
    sequence: entry.sequence,
    event: envelope(reduced),
    deviceRecord: verifiedDetail(entry.record, link, full && lineIsStorable(entry.event)),
  }
}

function invalidRecordRow(
  actor: DeviceAuditActor,
  batch: AgentAuditBatch.Batch,
  entry: Extract<AgentAuditBatch.Normalised, { kind: "invalid" }>,
  now: Date,
): AuditTrailRow {
  return {
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    actorEmail: actor.actorEmail || undefined,
    action: RECORD_INVALID_ACTION,
    resource: SEQUENCE_RESOURCE,
    resourceId: undefined,
    details: {
      deviceId: batch.deviceId,
      agentType: batch.agentType,
      sequence: entry.sequence,
      deviceRecord: { verification: "invalid", problem: entry.problem },
      caller: actor.deviceScope.caller,
      enrollment: actor.deviceScope.enrollment,
    },
    createdAt: now,
  }
}

function planRows(
  actor: DeviceAuditActor,
  batch: AgentAuditBatch.Batch,
  entries: readonly AgentAuditBatch.Normalised[],
  plan: ChainPlan,
  full: boolean,
  now: Date,
): Planned {
  const outcomes = entries.map((entry, index) => ({ entry, row: entryFor(entry, index, plan, full) }))
  const kept = outcomes.flatMap(({ row }) => (row !== null && row !== "invalid" ? [row] : []))
  const invalidRows = outcomes.flatMap(({ entry, row }) =>
    row === "invalid" && entry.kind === "invalid" ? [invalidRecordRow(actor, batch, entry, now)] : [],
  )
  const rows = [
    ...buildAuditRows(actor, { deviceId: batch.deviceId, agentType: batch.agentType, events: kept }, now),
    ...invalidRows,
  ]
  return { rows, dropped: outcomes.filter(({ row }) => row === null).length }
}

function findingRows(
  actor: DeviceAuditActor,
  batch: AgentAuditBatch.Batch,
  findings: readonly ChainFinding[],
  now: Date,
): AuditTrailRow[] {
  return findings.map((finding) => ({
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    actorEmail: actor.actorEmail || undefined,
    action: FINDING_ACTIONS[finding.kind],
    resource: SEQUENCE_RESOURCE,
    resourceId: undefined,
    details: {
      deviceId: batch.deviceId,
      agentType: batch.agentType,
      sequences: finding.sequences,
      caller: actor.deviceScope.caller,
      enrollment: actor.deviceScope.enrollment,
    },
    createdAt: now,
  }))
}

function sequenceEntries(entries: readonly AgentAuditBatch.Normalised[]) {
  return entries.map((entry) => ({
    sequence: entry.sequence,
    event: entry.kind === "invalid" ? null : { eventId: entry.event.eventId, timestamp: entry.event.timestamp },
  }))
}

function verifiedInputs(entries: readonly AgentAuditBatch.Normalised[]) {
  return entries.flatMap((entry, index) =>
    entry.kind === "verified"
      ? [
          {
            index,
            sequence: entry.sequence,
            hash: entry.record.hash,
            prev: entry.record.prev,
            key: entry.record.key,
            integrityAlert: isIntegrityAlert(entry.event),
          },
        ]
      : [],
  )
}

function maxOf(left: number | null, right: number | null): number | null {
  if (left === null) return right
  if (right === null) return left
  return Math.max(left, right)
}

function integrityRows(
  actor: DeviceAuditActor,
  batch: AgentAuditBatch.Batch,
  entries: readonly AgentAuditBatch.Normalised[],
  history: SequenceHistory,
  chain: DeviceChainState,
  plan: ChainPlan,
  now: Date,
): AuditTrailRow[] {
  const sequenceBatch = { deviceId: batch.deviceId, agentType: batch.agentType, events: sequenceEntries(entries) }
  const findings = sequenceFindings(
    { ...history, previousMax: maxOf(history.previousMax, chain.lastSequence) },
    sequenceBatch,
  )
  const chained = new Set(
    entries
      .filter(
        (entry) => entry.kind === "verified" && chain.lastSequence !== null && entry.sequence <= chain.lastSequence,
      )
      .map((entry) => entry.sequence),
  )
  const regressed = findings.regressed.filter((sequence) => !chained.has(sequence))
  return [
    ...buildSequenceRows(actor, sequenceBatch, { ...findings, regressed }, now),
    ...findingRows(actor, batch, plan.findings, now),
  ]
}

function storedHashes(history: SequenceHistory): ReadonlyMap<number, string> {
  return new Map(
    history.stored.flatMap(
      (row): Array<[number, string]> => (typeof row.hash === "string" ? [[row.sequence, row.hash]] : []),
    ),
  )
}

function headOf(chain: DeviceChainState): ChainHeadState {
  return { sequence: chain.lastSequence, hash: chain.lastHash, key: chain.publicKey }
}

async function saveChain(
  tx: ChainWriter,
  key: DeviceChainKey,
  actor: DeviceAuditActor,
  batch: AgentAuditBatch.Batch,
  chain: DeviceChainState,
  plan: ChainPlan,
  now: Date,
): Promise<void> {
  const lastFinding = plan.findings.at(-1)
  await saveDeviceChain(
    tx,
    key,
    {
      actorId: actor.actorId,
      agentType: batch.agentType,
      delivery: "records",
      lastSequence: plan.head.sequence,
      lastHash: plan.head.hash,
      publicKey: plan.head.key,
      reportedRecords: chain.reportedRecords,
      integrityAlerts: chain.integrityAlerts + plan.integrityAlerts,
      findings: chain.findings + plan.findings.length,
      lastRecordAt: now,
      ...(lastFinding ? { lastFinding: lastFinding.kind, lastFindingAt: now } : {}),
    },
    now,
  )
}

export async function ingestDeviceAuditBatch(
  input: DeviceAuditIngest,
  now: Date = new Date(),
): Promise<DeviceAuditBatch.Accepted> {
  const { actor, batch, full } = input
  const entries = AgentAuditBatch.normalise(batch)
  const key: DeviceChainKey = { tenantId: actor.tenantId, deviceId: batch.deviceId, scope: actor.deviceScope }
  return withTenantDbTransaction(actor.tenantId, async (tx) => {
    const chain = await lockDeviceChain(tx, key, {
      actorId: actor.actorId,
      agentType: batch.agentType,
      delivery: "records",
    })
    const history = await sequenceHistory(
      actor.tenantId,
      batch.deviceId,
      actor.deviceScope,
      entries.map((entry) => entry.sequence),
    )
    const plan = planChain(headOf(chain), verifiedInputs(entries), storedHashes(history))
    const findings = integrityRows(actor, batch, entries, history, chain, plan, now)
    if (findings.length > 0) {
      logger.warn("audit ingest: device audit sequence or chain finding", {
        tenantId: actor.tenantId,
        deviceId: batch.deviceId,
        findings: findings.length,
      })
      await tx.insert(auditTrailTable).values(await signAuditRows(findings))
    }
    const planned = planRows(actor, batch, entries, plan, full, now)
    const inserted =
      planned.rows.length === 0
        ? []
        : await tx
            .insert(auditTrailTable)
            .values(await signAuditRows([...planned.rows]))
            .onConflictDoNothing()
            .returning({ id: auditTrailTable.id })
    await saveChain(tx, key, actor, batch, chain, plan, now)
    return { accepted: inserted.length + planned.dropped, duplicate: planned.rows.length - inserted.length }
  })
}
