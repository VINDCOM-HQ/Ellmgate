import { toolRefusalOf, type ToolRefusalKind } from "@ellmgate-ai/sdk/refusal-text"

export type ToolDenialLabel = "rejected" | "blocked"

export type ToolFailureCode =
  | "error"
  | "permission_rejected"
  | "permission_denied"
  | "question_dismissed"
  | "policy_denied"

export interface ToolDenial {
  label: ToolDenialLabel
  caption: string
  reason?: string
}

const CAPTIONS: Readonly<Record<ToolRefusalKind, string>> = {
  policy: "blocked by policy",
  rejected: "rejected by you",
  dismissed: "dismissed",
}

const REASON_PREFIX: Readonly<Record<ToolDenialLabel, string>> = {
  blocked: "Reason: ",
  rejected: "Your reason: ",
}

export function classifyToolDenial(
  failure: ToolFailureCode | undefined,
  feedback?: string,
  errorMessage?: string,
): ToolDenial | undefined {
  const refusal = toolRefusalOf({ failure, feedback, errorMessage })
  if (!refusal) return undefined
  const label: ToolDenialLabel = refusal.kind === "rejected" ? "rejected" : "blocked"
  const caption = CAPTIONS[refusal.kind]
  return refusal.reason === undefined ? { label, caption } : { label, caption, reason: refusal.reason }
}

export function denialDetail(denial: ToolDenial): string | undefined {
  return denial.reason === undefined ? undefined : `${REASON_PREFIX[denial.label]}${denial.reason}`
}
