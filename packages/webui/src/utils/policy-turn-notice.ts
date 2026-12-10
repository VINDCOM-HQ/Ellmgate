import { PolicyRefusalClasses } from "@vindcom/platform-core/schemas/policy-refusal-classes"

export const POLICY_UNNAMED_ACTION = "an action"

const POLICY_STOP_REASONS = ["policy_blocked", "policy_block_limit"] as const

type PolicyStopReason = (typeof POLICY_STOP_REASONS)[number]

function isPolicyStopReason(reason: string): reason is PolicyStopReason {
  return POLICY_STOP_REASONS.some((known) => known === reason)
}

export function policyActionLabel(refusalClass: string | null | undefined): string {
  if (!refusalClass) return POLICY_UNNAMED_ACTION
  const known = PolicyRefusalClasses.CLASSES.some((entry) => entry.id === refusalClass)
  return known ? PolicyRefusalClasses.label(refusalClass) : POLICY_UNNAMED_ACTION
}

export function policyStopNotice(finishReason: string, refusalClass: string | null | undefined): string | null {
  if (!isPolicyStopReason(finishReason)) return null
  const action = policyActionLabel(refusalClass)
  return finishReason === "policy_blocked"
    ? `Your organisation's policy blocked ${action}. The agent stopped so you can review.`
    : `Your organisation's policy blocked ${action} again, so the agent stopped.`
}

export const POLICY_RETRY_PROMPT = "Try that again."
export const POLICY_CONTINUE_PROMPT = "Continue without that action."
export const POLICY_RETRY_LABEL = "Retry"
export const POLICY_CONTINUE_LABEL = "Continue without it"
export const POLICY_HOLD_SEND_BLOCKED =
  "This chat is paused. Choose Retry or Continue without it before you send anything else."
export const POLICY_HOLD_ACKNOWLEDGE_FAILED = "The chat could not be resumed. Check your connection and try again."

export type PolicyChoice = "retry" | "continue"

export type PolicyHoldState = {
  readonly class: string
  readonly reason: string
  readonly acknowledgementRequired: boolean
}

export const POLICY_HOLD_TITLE = "Paused by your organisation's policy"

export type PolicyStopView = {
  readonly title: string | null
  readonly text: string
  readonly held: boolean
  readonly actions: boolean
}

export function policyHoldNotice(refusalClass: string | null | undefined): string {
  const action = policyActionLabel(refusalClass)
  return `Your organisation's policy blocked ${action} several times in this chat, so the chat is paused. Choose how to go on before you send another message.`
}

export function policyChoicePrompt(choice: PolicyChoice): string {
  return choice === "retry" ? POLICY_RETRY_PROMPT : POLICY_CONTINUE_PROMPT
}

export function policyStopView(input: {
  readonly hold: PolicyHoldState | null | undefined
  readonly finishReason: string | null | undefined
  readonly refusalClass: string | null | undefined
}): PolicyStopView | null {
  if (input.hold?.acknowledgementRequired) {
    return { title: POLICY_HOLD_TITLE, text: policyHoldNotice(input.hold.class), held: true, actions: true }
  }
  if (!input.finishReason) return null
  const text = policyStopNotice(input.finishReason, input.refusalClass)
  if (!text) return null
  return { title: null, text, held: false, actions: input.finishReason === "policy_blocked" }
}
