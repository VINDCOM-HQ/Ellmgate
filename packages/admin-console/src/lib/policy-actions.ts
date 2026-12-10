import { Policy } from "@vindcom/platform-core/schemas/policy"

export type PolicyAction = Policy.Action
export type EditablePolicyAction = Policy.EditableAction

export const POLICY_ACTION_LABELS: Readonly<Record<EditablePolicyAction, string>> = {
  allow: "Allow",
  ask: "Ask",
  ask_every_time: "Ask every time",
  deny: "Block",
}

const POLICY_ACTION_DESCRIPTIONS: Readonly<Record<EditablePolicyAction, string>> = {
  allow: "Runs without asking",
  ask: "Asks; the person may allow this exact call for the rest of the session",
  ask_every_time: "Asks on every call; nothing is remembered",
  deny: "Never runs",
}

export const POLICY_ACTION_HELP =
  "Ask lets the person allow the same call (this tool with these exact arguments) for the rest of the session. Ask every time asks on every call."

type PolicyActionOption = { readonly value: EditablePolicyAction; readonly label: string; readonly description: string }

export const POLICY_ACTION_OPTIONS: readonly PolicyActionOption[] = Policy.EDITABLE_ACTIONS.map((value) => ({
  value,
  label: POLICY_ACTION_LABELS[value],
  description: POLICY_ACTION_DESCRIPTIONS[value],
}))

export function isPolicyAction(value: unknown): value is PolicyAction {
  return Policy.Action.safeParse(value).success
}

export function displayedAction(value: string): EditablePolicyAction {
  return isPolicyAction(value) ? Policy.normalised(value) : "deny"
}
