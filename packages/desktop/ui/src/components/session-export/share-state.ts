import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { timestampMillis } from "@ellmgate-ai/sdk"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"

type Policy = SessionExport.Policy
type Purpose = SessionExport.Purpose
type AudienceUser = SessionExportApi.AudienceUser
type AudienceRole = SessionExportApi.AudienceRole
type AudienceDepartment = SessionExportApi.AudienceDepartment

export type SelectedDepartment = AudienceDepartment & { readonly includeSubDepartments: boolean }

export type ShareDraft = {
  readonly purpose: Purpose
  readonly ttlDays: number
  readonly users: readonly AudienceUser[]
  readonly roles: readonly AudienceRole[]
  readonly departments: readonly SelectedDepartment[]
}

export type ShareStep = "configure" | "preview" | "done"

const PURPOSE_ORDER: readonly Purpose[] = ["colleague", "support", "archive"]

export function availablePurposes(policy: Policy): Purpose[] {
  return PURPOSE_ORDER.filter((purpose) => policy.allowedPurposes.includes(purpose))
}

export function clampTtlDays(value: number, policy: Policy): number {
  if (!Number.isFinite(value)) return Math.min(policy.defaultTtlDays, policy.maxTtlDays)
  return Math.min(Math.max(Math.trunc(value), 1), policy.maxTtlDays)
}

export function initialDraft(policy: Policy): ShareDraft {
  const purposes = availablePurposes(policy)
  return {
    purpose: purposes.includes("colleague") ? "colleague" : (purposes[0] ?? "colleague"),
    ttlDays: clampTtlDays(policy.defaultTtlDays, policy),
    users: [],
    roles: [],
    departments: [],
  }
}

export function isAudienceLocked(purpose: Purpose): boolean {
  return purpose === "support"
}

export function setPurpose(draft: ShareDraft, purpose: Purpose, policy: Policy): ShareDraft {
  if (!policy.allowedPurposes.includes(purpose)) return draft
  return { ...draft, purpose }
}

export function setTtlDays(draft: ShareDraft, value: number, policy: Policy): ShareDraft {
  return { ...draft, ttlDays: clampTtlDays(value, policy) }
}

export function toggleUser(draft: ShareDraft, user: AudienceUser): ShareDraft {
  const selected = draft.users.some((entry) => entry.id === user.id)
  return {
    ...draft,
    users: selected ? draft.users.filter((entry) => entry.id !== user.id) : [...draft.users, user],
  }
}

export function toggleRole(draft: ShareDraft, role: AudienceRole): ShareDraft {
  const selected = draft.roles.some((entry) => entry.id === role.id)
  return {
    ...draft,
    roles: selected ? draft.roles.filter((entry) => entry.id !== role.id) : [...draft.roles, role],
  }
}

export function toggleDepartment(draft: ShareDraft, department: AudienceDepartment): ShareDraft {
  const selected = draft.departments.some((entry) => entry.id === department.id)
  return {
    ...draft,
    departments: selected
      ? draft.departments.filter((entry) => entry.id !== department.id)
      : [...draft.departments, { ...department, includeSubDepartments: false }],
  }
}

export function setDepartmentSubtree(draft: ShareDraft, id: string, includeSubDepartments: boolean): ShareDraft {
  return {
    ...draft,
    departments: draft.departments.map((entry) => (entry.id === id ? { ...entry, includeSubDepartments } : entry)),
  }
}

export function audienceSize(draft: ShareDraft): number {
  return draft.users.length + draft.roles.length + draft.departments.length
}

export function canRequestPreview(draft: ShareDraft, policy: Policy): boolean {
  if (!policy.enabled) return false
  if (!policy.allowedPurposes.includes(draft.purpose)) return false
  if (draft.ttlDays < 1 || draft.ttlDays > policy.maxTtlDays) return false
  if (draft.purpose === "colleague") return audienceSize(draft) > 0
  return true
}

export function buildExportRequest(
  previewId: string,
  draft: ShareDraft,
  policy: Policy,
): SessionExportApi.CreateRequest {
  if (isAudienceLocked(draft.purpose)) {
    return {
      previewId,
      purpose: draft.purpose,
      ttlDays: clampTtlDays(draft.ttlDays, policy),
      audience: { users: [], roles: [], departments: [], access: "view" },
    }
  }
  return {
    previewId,
    purpose: draft.purpose,
    ttlDays: clampTtlDays(draft.ttlDays, policy),
    audience: {
      users: policy.audience.users ? draft.users.map((entry) => entry.id) : [],
      roles: policy.audience.roles ? draft.roles.map((entry) => entry.id) : [],
      departments: policy.audience.departments
        ? draft.departments.map((entry) => ({
            id: entry.id,
            includeSubDepartments: policy.audience.includeSubDepartments && entry.includeSubDepartments,
          }))
        : [],
      access: "view",
    },
  }
}

export type VisibleCandidates = {
  readonly users: readonly AudienceUser[]
  readonly roles: readonly AudienceRole[]
  readonly departments: readonly AudienceDepartment[]
}

export function visibleCandidates(
  candidates: SessionExportApi.AudienceCandidates | undefined,
  policy: Policy,
): VisibleCandidates {
  if (!candidates) return { users: [], roles: [], departments: [] }
  return {
    users: policy.audience.users && candidates.audience.users ? candidates.users : [],
    roles: policy.audience.roles && candidates.audience.roles ? candidates.roles : [],
    departments: policy.audience.departments && candidates.audience.departments ? candidates.departments : [],
  }
}

export type RedactionRow = { readonly kind: string; readonly count: number }

export function redactionRows(preview: SessionExportApi.Preview): RedactionRow[] {
  return Object.entries(preview.redaction.counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => ({ kind, count }))
    .toSorted((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
}

export function previewExpired(preview: SessionExportApi.Preview, now: number): boolean {
  return timestampMillis(preview.expiresAt) <= now
}

const BYTE_UNITS = ["B", "KB", "MB", "GB"] as const

export function formatBytes(bytes: number): string {
  const exponent = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1) : 0
  const value = bytes / 1024 ** exponent
  const rounded = exponent === 0 ? String(Math.round(value)) : value.toFixed(1)
  return `${rounded} ${BYTE_UNITS[exponent]}`
}

export function userLabel(user: AudienceUser): string {
  return user.displayName || user.email || user.id
}

const FAILURE_KEYS = {
  session_exports_disabled: "sharing.error.disabled",
  session_not_found: "sharing.error.notFound",
  not_found: "sharing.error.notFound",
  preview_expired: "sharing.error.previewExpired",
  bundle_too_large: "sharing.error.tooLarge",
  invalid_request: "sharing.error.invalid",
  console_unavailable: "sharing.error.unavailable",
  network_error: "sharing.error.unavailable",
  not_signed_in: "sharing.error.notSignedIn",
  rate_limited: "sharing.error.rateLimited",
  legal_hold: "sharing.error.legalHold",
  idempotency_key_reused: "sharing.error.conflict",
} as const

export type FailureKey =
  | (typeof FAILURE_KEYS)[keyof typeof FAILURE_KEYS]
  | "sharing.error.blocked"
  | "sharing.error.generic"

function isKnownFailureCode(code: string): code is keyof typeof FAILURE_KEYS {
  return Object.hasOwn(FAILURE_KEYS, code)
}

export function failureMessageKey(failure: { readonly code: string; readonly status: number }): FailureKey {
  if (isKnownFailureCode(failure.code)) return FAILURE_KEYS[failure.code]
  if (failure.status === 422) return "sharing.error.blocked"
  return "sharing.error.generic"
}
