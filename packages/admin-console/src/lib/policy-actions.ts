import { Policy } from "@vindcom/platform-core/schemas/policy"

export type PolicyAction = Policy.Action

export const POLICY_ACTION_LABELS: Readonly<Record<PolicyAction, string>> = {
  allow: "Allow",
  ask_allow_session: "Ask, allow for session",
  ask: "Ask every time",
  deny: "Deny",
}

const POLICY_ACTION_DESCRIPTIONS: Readonly<Record<PolicyAction, string>> = {
  allow: "Runs without asking",
  ask_allow_session: "Asks; the user may approve the rest of the session",
  ask: "Asks on every use; nothing is remembered",
  deny: "Never runs",
}

export const POLICY_ACTION_OPTIONS: readonly { value: PolicyAction; label: string; description: string }[] =
  Policy.ACTIONS.map((value) => ({
    value,
    label: POLICY_ACTION_LABELS[value],
    description: POLICY_ACTION_DESCRIPTIONS[value],
  }))

export function isPolicyAction(value: unknown): value is PolicyAction {
  return Policy.Action.safeParse(value).success
}
