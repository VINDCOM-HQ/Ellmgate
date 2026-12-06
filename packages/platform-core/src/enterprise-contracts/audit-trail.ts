export type AuditChainBreakKind =
  | "missing_rows"
  | "prev_hash_mismatch"
  | "row_hash_mismatch"
  | "signature_mismatch"
  | "unsigned_row"
  | "signing_key_unavailable"
  | "head_mismatch"
  | "unchained_rows"
  | "trigger_disabled"

export interface AuditChainBreak {
  readonly kind: AuditChainBreakKind
  readonly seq: number | null
  readonly id: string | null
  readonly createdAt: string | null
}

export interface AuditChainHead {
  readonly lastSeq: number
  readonly lastHash: string
  readonly genesisHash: string
  readonly prunedThroughSeq: number
  readonly prunedThroughHash: string | null
  readonly startedAt: string
}

export interface AuditChainReport {
  readonly ok: boolean
  readonly chainStarted: boolean
  readonly checkedRows: number
  readonly firstSeq: number | null
  readonly lastSeq: number
  readonly headHash: string | null
  readonly prunedThroughSeq: number
  readonly preChainRows: number
  readonly unchainedRows: number
  readonly triggerEnabled: boolean
  readonly signaturesChecked: number
  readonly brokenAt: AuditChainBreak | null
  readonly verifiedAt: string
}

export interface SequenceGap {
  missingFrom: number
  missingTo: number
  missingCount: number
}

export interface DeviceGapReport {
  deviceId: string
  gaps: SequenceGap[]
  maxSequence: number | null
  receivedCount: number
}

export interface AuditGapSummary {
  readonly devices: DeviceGapReport[]
  readonly deviceCount: number
  readonly gapCount: number
  readonly missingEventCount: number
  readonly truncated: boolean
}

export interface AuditGapQueryOptions {
  windowMinutes?: number
  deviceId?: string
}

export interface VerifyAuditChainOptions<Query> {
  readonly batchSize?: number
  readonly execute?: (query: Query) => Promise<unknown>
  readonly signingKey: (tenantId: string) => Promise<string | null>
}

export type AuditTrailConsoleModule<Query = unknown> = {
  readonly verifyChain: (tenantId: string, options: VerifyAuditChainOptions<Query>) => Promise<AuditChainReport>
  readonly gapSummary: (tenantId: string, options?: AuditGapQueryOptions) => Promise<AuditGapSummary>
}
