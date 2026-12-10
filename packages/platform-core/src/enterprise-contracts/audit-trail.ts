import type { AuditRecording } from "../schemas/audit-recording"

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

export type AuditDestinationGroupClass = "link" | "bulk"

export interface AuditDestinationGroup {
  readonly groupId: string
  readonly label: string
  readonly tokenClass: AuditDestinationGroupClass
  readonly revoked: boolean
}

export interface AuditDestinationOverrideView {
  readonly groupId: string
  readonly label: string
  readonly destination: AuditRecording.Destination
}

export interface AuditDestinationsView {
  readonly default: AuditRecording.Destination
  readonly overrides: readonly AuditDestinationOverrideView[]
  readonly groups: readonly AuditDestinationGroup[]
}

export interface AuditDestinationsChange {
  readonly before: AuditRecording.DestinationPolicy
  readonly after: AuditRecording.DestinationPolicy
}

export interface AuditDestinationsModule {
  readonly read: (tenantId: string) => Promise<AuditDestinationsView>
  readonly replace: (
    tenantId: string,
    policy: AuditRecording.DestinationPolicy,
    actorId: string | null,
  ) => Promise<AuditDestinationsChange>
  readonly resolve: (tenantId: string, groupId: string | null) => Promise<AuditRecording.Destination>
  readonly etagPart: (tenantId: string) => Promise<string>
}

export type DeviceReportingDelivery = "records" | "reports"

export interface DeviceReportingEntry {
  readonly deviceId: string
  readonly agentType: string
  readonly delivery: DeviceReportingDelivery
  readonly lastSequence: number | null
  readonly lastRecordAt: string | null
  readonly lastReportAt: string | null
  readonly reportedRecords: number
  readonly integrityAlerts: number
  readonly findings: number
  readonly lastFinding: string | null
  readonly lastFindingAt: string | null
  readonly silent: boolean
}

export interface DeviceReportingSummary {
  readonly devices: number
  readonly reportingByOsLog: number
  readonly silent: number
  readonly withFindings: number
}

export interface DeviceReportingReport {
  readonly devices: readonly DeviceReportingEntry[]
  readonly summary: DeviceReportingSummary
  readonly truncated: boolean
}

export interface DeviceReportingOptions {
  readonly limit?: number
}

export type AuditTrailConsoleModule<Query = unknown> = {
  readonly verifyChain: (tenantId: string, options: VerifyAuditChainOptions<Query>) => Promise<AuditChainReport>
  readonly gapSummary: (tenantId: string, options?: AuditGapQueryOptions) => Promise<AuditGapSummary>
  readonly destinations: AuditDestinationsModule
  readonly deviceReporting: (tenantId: string, options?: DeviceReportingOptions) => Promise<DeviceReportingReport>
}
