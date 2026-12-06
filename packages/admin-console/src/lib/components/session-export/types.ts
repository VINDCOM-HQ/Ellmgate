export type ExportStatus = "live" | "expired" | "revoked"
export type ExportPurpose = "colleague" | "support" | "archive"

export type ExportSummaryView = {
  id: string
  title: string
  tag: string | null
  purpose: ExportPurpose
  origin: string
  owner: { id: string; email: string; displayName: string } | null
  status: ExportStatus
  legalHold: boolean
  injectionSuspected: boolean
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  bundleBytes: number
  stats: { messages: number; parts: number; toolCalls: number; diffs: number }
  producer: { surface: string | null; version: string | null }
  redactionCounts: Record<string, number>
  audience: { users: number; roles: number; departments: number; access: "view" }
  permissions: {
    via: "owner" | "admin" | "grant" | null
    readContent: boolean
    update: boolean
    revoke: boolean
    delete: boolean
    legalHold: boolean
    accessLog: boolean
  }
}

export type ExportDetailView = ExportSummaryView & {
  formatVersion: number
  contentSha256: string | null
  injectionTypes: string[]
  legalHoldSetAt: string | null
  grants: Array<{
    subjectType: "user" | "role" | "department"
    subjectId: string
    includeSubDepartments: boolean
    access: "view"
    label: string
  }>
  accessLog: Array<{ at: string; action: string; actorEmail: string | null; status: number | null; via: string | null }>
}

export const STATUS_BADGE: Record<ExportStatus, string> = {
  live: "badge badge-green",
  expired: "badge badge-gray",
  revoked: "badge badge-red",
}

export const STATUS_LABEL: Record<ExportStatus, string> = { live: "Live", expired: "Expired", revoked: "Revoked" }

export const PURPOSE_LABEL: Record<ExportPurpose, string> = {
  colleague: "Colleague",
  support: "Support",
  archive: "Archive",
}

export function formatDateTime(value: string): string {
  return new Date(value).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function audienceSummary(audience: ExportSummaryView["audience"]): string {
  const parts = [
    audience.users > 0 ? `${audience.users} user${audience.users === 1 ? "" : "s"}` : null,
    audience.roles > 0 ? `${audience.roles} role${audience.roles === 1 ? "" : "s"}` : null,
    audience.departments > 0 ? `${audience.departments} dept${audience.departments === 1 ? "" : "s"}` : null,
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(", ") : "Only the owner"
}
