import type { HarnessCheckLabel, HarnessCheckSubAgentLabel, HarnessTriggerEvent, ProbeLabel } from "@ellmgate-ai/sdk"
import { plainRefusalText } from "@ellmgate-ai/sdk/refusal-text"

export const NAME_LIMIT = 64

export type RequestOrigin =
  | { readonly kind: "check"; readonly name: string; readonly event: HarnessTriggerEvent }
  | { readonly kind: "reviewer"; readonly name: string; readonly event: HarnessTriggerEvent }
  | { readonly kind: "probe"; readonly index: number }

export type LabelledRequest = {
  readonly harnessCheck?: HarnessCheckLabel
  readonly harnessCheckSubAgent?: HarnessCheckSubAgentLabel
  readonly probe?: ProbeLabel
}

export const displayName = (raw: string): string | undefined => plainRefusalText(raw, NAME_LIMIT)

export type AttemptLabel = { readonly key: string; readonly vars?: { readonly attempt: number } }

export const attemptLabel = (index: number): AttemptLabel =>
  index === 0 ? { key: "chat.harness.probeBase" } : { key: "chat.harness.probe", vars: { attempt: index } }

function checkOrigin(label: HarnessCheckLabel | undefined): RequestOrigin[] {
  const name = label ? displayName(label.script) : undefined
  return label && name ? [{ kind: "check", name, event: label.event }] : []
}

function reviewerOrigin(label: HarnessCheckSubAgentLabel | undefined): RequestOrigin[] {
  const name = label ? displayName(label.persona) : undefined
  return label && name ? [{ kind: "reviewer", name, event: label.event }] : []
}

function probeOrigin(label: ProbeLabel | undefined): RequestOrigin[] {
  return label ? [{ kind: "probe", index: label.index }] : []
}

export function requestOrigins(request: LabelledRequest): RequestOrigin[] {
  return [
    ...checkOrigin(request.harnessCheck),
    ...reviewerOrigin(request.harnessCheckSubAgent),
    ...probeOrigin(request.probe),
  ]
}

export const NAME_MARK = "\uE000"

export function splitAtName(sentence: string) {
  const at = sentence.indexOf(NAME_MARK)
  if (at === -1) return { before: sentence, after: "" }
  return { before: sentence.slice(0, at), after: sentence.slice(at + NAME_MARK.length) }
}

export const displayText = (raw: string): string | undefined => plainRefusalText(raw)
