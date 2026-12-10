import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { ExportSummaryView } from "./types"

export type PolicyViewer = { readonly isAdmin: boolean; readonly enterprise: boolean; readonly dataProtection: boolean }

export type ExportListScope = "mine" | "shared" | "all"

export type AdminContentAccess = SessionExport.Policy["adminContentAccess"]

export const ADMIN_CONTENT_ACCESS_OPTIONS: readonly { readonly value: AdminContentAccess; readonly label: string }[] = [
  { value: "full", label: "All exports (audited)" },
  { value: "support_and_hold_only", label: "Support and legal hold only" },
]

export function policyReadOnly(viewer: PolicyViewer): boolean {
  return !viewer.isAdmin
}

export function policyPurposes(viewer: PolicyViewer): readonly SessionExport.Purpose[] {
  return viewer.enterprise ? ["colleague", "support", "archive"] : ["colleague", "support"]
}

export function maxTtlLimitDays(viewer: PolicyViewer): number {
  return viewer.enterprise ? SessionExport.LIMITS.archiveMaxTtlDays : SessionExport.LIMITS.communityMaxTtlDays
}

export function readAdminContentAccess(value: string): AdminContentAccess {
  return value === "full" ? "full" : "support_and_hold_only"
}

export function chatDownloadAllowed(policy: Pick<SessionExport.Policy, "ownerCanDownload">): boolean {
  return SessionExport.chatDownloadAllowed(policy)
}

export function exportListScopes(isAdmin: boolean): readonly ExportListScope[] {
  return isAdmin ? ["mine", "shared", "all"] : ["mine", "shared"]
}

export type ExportDetailActions = {
  readonly legalHold: { readonly label: string; readonly hold: boolean } | null
  readonly revoke: boolean
  readonly delete: boolean
  readonly readContent: boolean
}

export function exportDetailActions(
  detail: Pick<ExportSummaryView, "legalHold" | "status" | "permissions">,
): ExportDetailActions {
  const { permissions } = detail
  return {
    legalHold: permissions.legalHold
      ? { label: detail.legalHold ? "Release legal hold" : "Place legal hold", hold: !detail.legalHold }
      : null,
    revoke: permissions.revoke && detail.status !== "revoked",
    delete: permissions.delete,
    readContent: permissions.readContent,
  }
}
