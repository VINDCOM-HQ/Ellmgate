import {
  ORGANISATION_REFUSAL_TEXT,
  toolRefusalOf,
  type ToolRefusalKind,
  type ToolRefusalSource,
} from "@ellmgate-ai/sdk/refusal-text"

export type ToolDenialLabel = "rejected" | "blocked"

export type ToolFailureCode =
  | "error"
  | "permission_rejected"
  | "permission_denied"
  | "question_dismissed"
  | "policy_denied"

export type { ToolRefusalSource }

export interface ToolDenialFields {
  failure?: ToolFailureCode
  feedback?: string
  errorMessage?: string
  refusalSource?: ToolRefusalSource
  policyDetail?: string
}

export interface ToolDenial {
  label: ToolDenialLabel
  refusal: ToolRefusalKind
  caption: string
  reason?: string
  policyDetail?: string
}

export const POLICY_DETAIL_SUMMARY = "Policy details"

const CAPTIONS: Readonly<Record<ToolRefusalKind, string>> = {
  organisation: "blocked by policy",
  policy: "blocked by policy",
  rejected: "rejected by you",
  dismissed: "dismissed",
}

const REASON_PREFIX: Readonly<Record<ToolDenialLabel, string>> = {
  blocked: "Reason: ",
  rejected: "Your reason: ",
}

export function classifyToolDenial(fields: ToolDenialFields): ToolDenial | undefined {
  const refusal = toolRefusalOf(fields)
  if (!refusal) return undefined
  const label: ToolDenialLabel = refusal.kind === "rejected" ? "rejected" : "blocked"
  return {
    label,
    refusal: refusal.kind,
    caption: CAPTIONS[refusal.kind],
    ...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
    ...(refusal.detail === undefined ? {} : { policyDetail: refusal.detail }),
  }
}

export function denialDetail(denial: ToolDenial): string | undefined {
  if (denial.refusal === "organisation") return ORGANISATION_REFUSAL_TEXT
  return denial.reason === undefined ? undefined : `${REASON_PREFIX[denial.label]}${denial.reason}`
}

export function denialPolicyDetail(denial: ToolDenial): string | undefined {
  return denial.refusal === "organisation" ? denial.policyDetail : undefined
}
