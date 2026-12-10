import {
  encodeSiemRecordLine,
  siemApplicationLogRecord,
  siemAuditRecord,
  siemLineBytes,
  siemRecordLine,
  type SiemApplicationLogSource,
  type SiemAuditSource,
} from "@vindcom/platform-core/schemas/siem-record"
import { NO_CHANGE_VALUES, type SiemChangeValues } from "./siem-console-change"

export const SIEM_BATCH_MAX_BYTES = 512 * 1024

export type SiemBatch = {
  readonly payload: string
  readonly auditIds: readonly string[]
  readonly logIds: readonly string[]
}

type Candidate = { readonly line: string; readonly kind: "audit" | "log"; readonly id: string }

function auditCandidate(row: SiemAuditSource, changes: SiemChangeValues): Candidate {
  return { line: siemRecordLine(siemAuditRecord(row, changes.get(row.id))), kind: "audit", id: row.id }
}

function logCandidate(row: SiemApplicationLogSource): Candidate {
  return { line: siemRecordLine(siemApplicationLogRecord(row)), kind: "log", id: row.id }
}

function interleave(
  audit: readonly SiemAuditSource[],
  logs: readonly SiemApplicationLogSource[],
  changes: SiemChangeValues,
): Candidate[] {
  return Array.from({ length: Math.max(audit.length, logs.length) }, (_, index) => {
    const auditRow = audit[index]
    const logRow = logs[index]
    return [...(auditRow ? [auditCandidate(auditRow, changes)] : []), ...(logRow ? [logCandidate(logRow)] : [])]
  }).flat()
}

function boundedPrefix(candidates: readonly Candidate[]): readonly Candidate[] {
  const fit = candidates.reduce<{ readonly bytes: number; readonly count: number; readonly full: boolean }>(
    (state, candidate) => {
      if (state.full) return state
      const bytes = state.bytes + siemLineBytes(candidate.line)
      return bytes > SIEM_BATCH_MAX_BYTES ? { ...state, full: true } : { bytes, count: state.count + 1, full: false }
    },
    { bytes: 0, count: 0, full: false },
  )
  return candidates.slice(0, fit.count)
}

function idsOf(candidates: readonly Candidate[], kind: Candidate["kind"]): string[] {
  return candidates.filter((candidate) => candidate.kind === kind).map((candidate) => candidate.id)
}

export function buildSiemBatch(
  audit: readonly SiemAuditSource[],
  logs: readonly SiemApplicationLogSource[],
  changes: SiemChangeValues = NO_CHANGE_VALUES,
): SiemBatch {
  const included = boundedPrefix(interleave(audit, logs, changes))
  return {
    payload: included.map((candidate) => candidate.line).join(""),
    auditIds: idsOf(included, "audit"),
    logIds: idsOf(included, "log"),
  }
}

export function siemNdjson(
  audit: readonly SiemAuditSource[],
  logs: readonly SiemApplicationLogSource[],
  changes: SiemChangeValues = NO_CHANGE_VALUES,
): string {
  return [
    ...audit.map((row) => siemAuditRecord(row, changes.get(row.id))),
    ...logs.map(siemApplicationLogRecord),
  ]
    .map(encodeSiemRecordLine)
    .join("")
}
