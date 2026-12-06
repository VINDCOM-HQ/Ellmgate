import { z } from "zod"

export const ChainBreak = z.object({
  kind: z.string(),
  seq: z.number().nullable(),
  id: z.string().nullable(),
  createdAt: z.string().nullable(),
})
export type ChainBreak = z.infer<typeof ChainBreak>

export const ChainReport = z.object({
  ok: z.boolean(),
  chainStarted: z.boolean(),
  checkedRows: z.number(),
  firstSeq: z.number().nullable(),
  lastSeq: z.number(),
  headHash: z.string().nullable(),
  prunedThroughSeq: z.number(),
  preChainRows: z.number(),
  unchainedRows: z.number(),
  triggerEnabled: z.boolean(),
  signaturesChecked: z.number(),
  brokenAt: ChainBreak.nullable(),
  verifiedAt: z.string(),
})
export type ChainReport = z.infer<typeof ChainReport>

const GapRange = z.object({ missingFrom: z.number(), missingTo: z.number(), missingCount: z.number() })
export type GapRange = z.infer<typeof GapRange>

export const AuditGaps = z.object({
  summary: z.object({ deviceCount: z.number(), gapCount: z.number(), missingEventCount: z.number() }),
  devices: z.array(z.object({ deviceId: z.string(), gaps: z.array(GapRange) })).default([]),
  truncated: z.boolean().default(false),
})
export type AuditGaps = z.infer<typeof AuditGaps>

export const BREAK_LABELS: Readonly<Record<string, string>> = {
  missing_rows: "Rows are missing from the chain",
  prev_hash_mismatch: "A row does not link to the row before it",
  row_hash_mismatch: "A row was changed after it was written",
  signature_mismatch: "A row signature does not match",
  unsigned_row: "A row was written without a signature",
  signing_key_unavailable: "The audit signing key could not be loaded, so signatures cannot be verified",
  head_mismatch: "The chain head does not match the last row",
  unchained_rows: "Rows were written without the chain trigger",
  trigger_disabled: "The chain trigger is disabled",
}

export function canVerifyAuditTrail(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_security === true
}

export function readChainReport(body: unknown): ChainReport | null {
  const parsed = z.object({ data: ChainReport }).safeParse(body)
  return parsed.success ? parsed.data.data : null
}

export function chainReportTitle(report: ChainReport): string {
  return report.ok ? "Audit trail verified" : "Audit trail verification failed"
}

export function chainBreakText(brokenAt: ChainBreak): string {
  const label = BREAK_LABELS[brokenAt.kind] ?? brokenAt.kind
  const at = brokenAt.seq !== null ? ` at sequence ${brokenAt.seq}` : ""
  const when = brokenAt.createdAt ? ` (${new Date(brokenAt.createdAt).toLocaleString()})` : ""
  return `First broken link: ${label}${at}${when}.`
}

export function readAuditGaps(body: unknown): AuditGaps | null {
  const parsed = z.object({ data: AuditGaps }).safeParse(body)
  return parsed.success ? parsed.data.data : null
}

export function gapSummaryText(gaps: AuditGaps): string {
  const { summary } = gaps
  const base = `${summary.gapCount} gap ranges across ${summary.deviceCount} devices (${summary.missingEventCount} missing agent audit events).`
  return gaps.truncated ? `${base} Only the first devices and gap ranges are listed below.` : base
}

export function gapRangeText(gap: GapRange): string {
  return `Missing sequences ${gap.missingFrom} to ${gap.missingTo} (${gap.missingCount} events)`
}

export function devicesWithGaps(gaps: AuditGaps): AuditGaps["devices"] {
  return gaps.devices.filter((device) => device.gaps.length > 0)
}
