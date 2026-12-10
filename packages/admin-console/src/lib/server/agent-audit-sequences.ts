import type { AuditActorContext, AuditTrailRow } from "./agent-audit"

export interface StoredSequence {
  sequence: number
  eventId: number
  occurredAt: string
  hash?: string | null
}

export interface SequenceEntry {
  readonly sequence: number
  readonly event: { readonly eventId: number; readonly timestamp: string } | null
}

export interface SequenceBatch {
  readonly deviceId: string
  readonly agentType: string
  readonly events: readonly SequenceEntry[]
}

export interface SequenceHistory {
  previousMax: number | null
  stored: readonly StoredSequence[]
}

export interface SequenceGap {
  from: number
  to: number
}

export interface SequenceFindings {
  gaps: readonly SequenceGap[]
  reused: readonly number[]
  regressed: readonly number[]
}

export const SEQUENCE_GAP_ACTION = "agent.audit.sequence_gap"
export const SEQUENCE_REUSED_ACTION = "agent.audit.sequence_reused"
export const SEQUENCE_REGRESSED_ACTION = "agent.audit.sequence_regressed"
export const SEQUENCE_RESOURCE = "agent_audit"

export function sequenceFindings(history: SequenceHistory, batch: SequenceBatch): SequenceFindings {
  const stored = new Map(history.stored.map((row) => [row.sequence, row]))
  const reused = batch.events
    .filter((entry) => {
      const earlier = stored.get(entry.sequence)
      return (
        earlier !== undefined &&
        entry.event !== null &&
        (earlier.eventId !== entry.event.eventId || earlier.occurredAt !== entry.event.timestamp)
      )
    })
    .map((entry) => entry.sequence)
  const fresh = [
    ...new Set(batch.events.map((entry) => entry.sequence).filter((sequence) => !stored.has(sequence))),
  ].sort((left, right) => left - right)
  const previousMax = history.previousMax
  const regressed = previousMax === null ? [] : fresh.filter((sequence) => sequence < previousMax)
  const start = previousMax === null ? (fresh[0] ?? 0) : previousMax + 1
  const walk = fresh.reduce<{ expected: number; gaps: SequenceGap[] }>(
    (state, sequence) => ({
      expected: Math.max(state.expected, sequence + 1),
      gaps: sequence > state.expected ? [...state.gaps, { from: state.expected, to: sequence - 1 }] : state.gaps,
    }),
    { expected: start, gaps: [] },
  )
  return { gaps: walk.gaps, reused, regressed }
}

export function buildSequenceRows(
  actor: AuditActorContext,
  batch: Pick<SequenceBatch, "deviceId" | "agentType">,
  findings: SequenceFindings,
  now: Date = new Date(),
): AuditTrailRow[] {
  const row = (action: string, details: Record<string, unknown>): AuditTrailRow => ({
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    actorEmail: actor.actorEmail || undefined,
    action,
    resource: SEQUENCE_RESOURCE,
    resourceId: undefined,
    details: { deviceId: batch.deviceId, agentType: batch.agentType, ...details },
    createdAt: now,
  })
  return [
    ...findings.gaps.map((gap) => row(SEQUENCE_GAP_ACTION, { firstSequence: gap.from, lastSequence: gap.to })),
    ...(findings.reused.length > 0 ? [row(SEQUENCE_REUSED_ACTION, { sequences: findings.reused })] : []),
    ...(findings.regressed.length > 0 ? [row(SEQUENCE_REGRESSED_ACTION, { sequences: findings.regressed })] : []),
  ]
}
