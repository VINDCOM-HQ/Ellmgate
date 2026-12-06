export type ToolDenialLabel = "rejected" | "blocked"

export type ToolFailureCode =
  | "error"
  | "permission_rejected"
  | "permission_denied"
  | "question_dismissed"
  | "policy_denied"

export interface ToolDenial {
  label: ToolDenialLabel
  feedback?: string
}

export function classifyToolDenial(failure: ToolFailureCode | undefined, feedback?: string): ToolDenial | undefined {
  if (failure === undefined || failure === "error") return undefined
  const label: ToolDenialLabel = failure === "permission_rejected" ? "rejected" : "blocked"
  return feedback ? { label, feedback } : { label }
}
