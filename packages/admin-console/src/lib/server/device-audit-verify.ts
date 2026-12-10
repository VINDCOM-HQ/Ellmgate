import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"

export type ChainHeadState = {
  readonly sequence: number | null
  readonly hash: string | null
  readonly key: string | null
}

export type VerifiedRecordInput = {
  readonly index: number
  readonly sequence: number
  readonly hash: string
  readonly prev: string
  readonly key: string
  readonly integrityAlert: boolean
}

export type ChainFindingKind = "chain_break" | "key_changed"

export type ChainFinding = {
  readonly kind: ChainFindingKind
  readonly sequences: readonly number[]
}

export type ChainPlan = {
  readonly links: ReadonlyMap<number, DeviceAuditRecord.Link>
  readonly head: ChainHeadState
  readonly findings: readonly ChainFinding[]
  readonly integrityAlerts: number
}

type Walk = {
  readonly head: ChainHeadState
  readonly known: ReadonlyMap<number, string>
  readonly links: ReadonlyMap<number, DeviceAuditRecord.Link>
  readonly breaks: readonly number[]
  readonly keyChanges: readonly number[]
  readonly integrityAlerts: number
}

function previousHead(head: ChainHeadState, key: string): DeviceAuditRecord.ChainHead | null {
  if (head.sequence === null || head.hash === null) return null
  return { sequence: head.sequence, hash: head.hash, key }
}

function linkOf(head: ChainHeadState, record: VerifiedRecordInput): DeviceAuditRecord.Link {
  if (head.key !== null && head.key !== record.key) return "key_changed"
  return DeviceAuditRecord.link(previousHead(head, record.key), record)
}

function isFork(head: ChainHeadState, known: ReadonlyMap<number, string>, record: VerifiedRecordInput): boolean {
  if (head.sequence === null || record.sequence > head.sequence) return false
  const expected = known.get(record.sequence)
  return expected !== undefined && expected !== record.hash
}

function isAhead(head: ChainHeadState, record: VerifiedRecordInput): boolean {
  return head.sequence === null || record.sequence > head.sequence
}

function step(walk: Walk, record: VerifiedRecordInput): Walk {
  const link = linkOf(walk.head, record)
  const forked = isFork(walk.head, walk.known, record)
  const ahead = isAhead(walk.head, record)
  const keyChanged = link === "key_changed"
  const head: ChainHeadState = ahead
    ? { sequence: record.sequence, hash: record.hash, key: record.key }
    : { ...walk.head, key: keyChanged ? record.key : walk.head.key }
  return {
    head,
    known: ahead ? new Map([...walk.known, [record.sequence, record.hash]]) : walk.known,
    links: new Map([...walk.links, [record.index, link]]),
    breaks: link === "chain_break" || forked ? [...walk.breaks, record.sequence] : walk.breaks,
    keyChanges: keyChanged ? [...walk.keyChanges, record.sequence] : walk.keyChanges,
    integrityAlerts: walk.integrityAlerts + (ahead && record.integrityAlert ? 1 : 0),
  }
}

function knownHashes(head: ChainHeadState, stored: ReadonlyMap<number, string>): ReadonlyMap<number, string> {
  if (head.sequence === null || head.hash === null) return stored
  return new Map([...stored, [head.sequence, head.hash]])
}

export function planChain(
  head: ChainHeadState,
  records: readonly VerifiedRecordInput[],
  stored: ReadonlyMap<number, string>,
): ChainPlan {
  const ordered = [...records].sort((left, right) => left.sequence - right.sequence || left.index - right.index)
  const walk = ordered.reduce(step, {
    head,
    known: knownHashes(head, stored),
    links: new Map(),
    breaks: [],
    keyChanges: [],
    integrityAlerts: 0,
  })
  const findings: ChainFinding[] = [
    ...(walk.breaks.length > 0 ? [{ kind: "chain_break" as const, sequences: [...new Set(walk.breaks)] }] : []),
    ...(walk.keyChanges.length > 0 ? [{ kind: "key_changed" as const, sequences: [...new Set(walk.keyChanges)] }] : []),
  ]
  return { links: walk.links, head: walk.head, findings, integrityAlerts: walk.integrityAlerts }
}
