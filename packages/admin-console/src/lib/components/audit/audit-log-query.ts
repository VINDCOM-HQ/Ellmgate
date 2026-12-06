import { AUDIT_SOURCES, type AuditSource } from "#lib/audit-source.ts"

export const AUDIT_LOG_LIST_PATH = "/api/v1/audit-trail"

export type AuditLogFilterForm = {
  readonly from: string
  readonly to: string
  readonly actor: string
  readonly action: string
  readonly source: AuditSource | ""
}

export const EMPTY_AUDIT_LOG_FILTERS: AuditLogFilterForm = { from: "", to: "", actor: "", action: "", source: "" }

function instant(local: string): string | null {
  if (local.trim() === "") return null
  const parsed = new Date(local)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function isSource(value: string): value is AuditSource {
  return (AUDIT_SOURCES as readonly string[]).includes(value)
}

export function auditLogListUrl(filters: AuditLogFilterForm, cursor: string | null, limit: number): string {
  const entries: [string, string | null][] = [
    ["from", instant(filters.from)],
    ["to", instant(filters.to)],
    ["actor", filters.actor.trim() || null],
    ["action", filters.action.trim() || null],
    ["source", isSource(filters.source) ? filters.source : null],
    ["cursor", cursor],
    ["limit", String(limit)],
  ]
  const params = new URLSearchParams(entries.filter((entry): entry is [string, string] => entry[1] !== null))
  return `${AUDIT_LOG_LIST_PATH}?${params.toString()}`
}
