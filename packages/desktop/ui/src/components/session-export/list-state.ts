import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"

type ExportSummary = SessionExportApi.Summary

export type ExportScope = "shared" | "mine"

export function canRevokeExport(summary: ExportSummary): boolean {
  return summary.status === "live" && summary.permissions.revoke
}

export function ownerLabel(summary: ExportSummary): string | undefined {
  const owner = summary.owner
  if (!owner) return undefined
  return owner.displayName || owner.email || undefined
}

export function sortExports(list: readonly ExportSummary[]): ExportSummary[] {
  const rank = { live: 0, expired: 1, revoked: 2 } as const
  return list.toSorted((a, b) => rank[a.status] - rank[b.status] || Date.parse(b.createdAt) - Date.parse(a.createdAt))
}

export function markRevoked(list: readonly ExportSummary[], id: string, revokedAt: string): ExportSummary[] {
  return list.map((entry): ExportSummary => (entry.id === id ? { ...entry, status: "revoked", revokedAt } : entry))
}
