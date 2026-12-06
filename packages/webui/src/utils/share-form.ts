import {
  CreateShareRequest,
  type ShareAudienceResponse,
  type SharePurpose,
} from "@vindcom/platform-core/gateway-api/schemas.gen"

export type AudienceKind = "users" | "roles" | "departments"

export type AudienceEntry = {
  kind: AudienceKind
  id: string
  label: string
  includeSubDepartments: boolean
}

export type ShareSelection = readonly AudienceEntry[]

const TTL_PRESETS = [1, 7, 14, 30, 60, 90, 180, 365, 730, 3650] as const

const PURPOSE_LABELS: Record<SharePurpose, string> = {
  colleague: "Colleagues",
  support: "Support team",
  archive: "Archive",
}

export function purposeLabel(purpose: SharePurpose): string {
  return PURPOSE_LABELS[purpose]
}

export function ttlOptions(policy: ShareAudienceResponse["policy"]): number[] {
  const bounded = TTL_PRESETS.filter((days) => days <= policy.maxTtlDays)
  const withDefault = [...bounded, Math.min(policy.defaultTtlDays, policy.maxTtlDays), policy.maxTtlDays]
  return [...new Set(withDefault)].sort((a, b) => a - b)
}

export function ttlLabel(days: number): string {
  if (days === 1) return "1 day"
  if (days % 365 === 0) return days === 365 ? "1 year" : `${days / 365} years`
  return `${days} days`
}

export function isSelected(selection: ShareSelection, kind: AudienceKind, id: string): boolean {
  return selection.some((entry) => entry.kind === kind && entry.id === id)
}

export function toggleEntry(selection: ShareSelection, entry: AudienceEntry): ShareSelection {
  if (isSelected(selection, entry.kind, entry.id)) {
    return selection.filter((existing) => !(existing.kind === entry.kind && existing.id === entry.id))
  }
  return [...selection, entry]
}

export function setIncludeSubDepartments(selection: ShareSelection, id: string, include: boolean): ShareSelection {
  return selection.map((entry) =>
    entry.kind === "departments" && entry.id === id ? { ...entry, includeSubDepartments: include } : entry,
  )
}

export function selectionForPurpose(selection: ShareSelection, purpose: SharePurpose): ShareSelection {
  return purpose === "support" ? selection.filter((entry) => entry.kind === "roles") : selection
}

export function canSubmit(selection: ShareSelection, purpose: SharePurpose): boolean {
  return purpose === "support" || selection.length > 0
}

export function buildShareRequest(
  selection: ShareSelection,
  ttlDays: number,
  purpose: SharePurpose,
): CreateShareRequest {
  const scoped = selectionForPurpose(selection, purpose)
  return CreateShareRequest.parse({
    grants: {
      users: scoped.filter((entry) => entry.kind === "users").map((entry) => entry.id),
      roles: scoped.filter((entry) => entry.kind === "roles").map((entry) => entry.id),
      departments: scoped
        .filter((entry) => entry.kind === "departments")
        .map((entry) => ({ id: entry.id, includeSubDepartments: entry.includeSubDepartments })),
    },
    ttlDays,
    purpose,
  })
}

export function shareUrl(origin: string, shareId: string): string {
  return `${origin}/shared/${encodeURIComponent(shareId)}`
}

export function shareErrorMessage(status: number | null): string {
  if (status === 400)
    return "The share was not accepted. Check the audience and expiry against your organisation's policy."
  if (status === 403) return "Sharing is turned off for you by your administrator."
  if (status === 404) return "This chat could not be found."
  if (status === 429) return "Too many sharing requests. Try again in a minute."
  if (status !== null && status >= 500)
    return "The admin console is unavailable, so nothing was shared. Try again shortly."
  return "Something went wrong while sharing. Try again."
}

export function userLabel(user: { displayName?: string | null; email?: string | null; id: string }): string {
  const name = user.displayName?.trim()
  if (name) return user.email ? `${name} (${user.email})` : name
  return user.email ?? "Unnamed user"
}

export function formatExpiry(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return "unknown"
  const days = Math.ceil((at.getTime() - now.getTime()) / 86_400_000)
  const date = at.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })
  if (days <= 0) return `${date} (expired)`
  if (days === 1) return `${date} (tomorrow)`
  return `${date} (in ${days} days)`
}
