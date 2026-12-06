export interface McpServerApprovalDisplay {
  readonly label: string
  readonly badgeClass: string
  readonly title: string
  readonly togglable: boolean
}

const ARCHIVED: McpServerApprovalDisplay = {
  label: "Archived",
  badgeClass: "badge-gray",
  title:
    "Decommissioned by a platform upgrade. No client can reach it. Add a new server if you still need this connector.",
  togglable: false,
}

const NOT_APPROVED: McpServerApprovalDisplay = {
  label: "Not approved",
  badgeClass: "badge-amber",
  title: "No client can reach this server. Save it once from the console to approve it.",
  togglable: true,
}

export function describeMcpServerApproval(approvalState: string): McpServerApprovalDisplay | null {
  if (approvalState === "approved") return null
  if (approvalState === "archived") return ARCHIVED
  return NOT_APPROVED
}
