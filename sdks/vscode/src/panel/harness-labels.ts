import type { z } from "zod"
import type { zHarnessTriggerEvent, zProbeLabel } from "@ellmgate-ai/sdk/engine-zod"
import { askingSubject } from "./sub-agent-request"

export type HarnessTriggerEvent = z.infer<typeof zHarnessTriggerEvent>

export type LabelledRequest = {
  readonly agent?: string
  readonly probe?: z.infer<typeof zProbeLabel>
  readonly harnessCheck?: { readonly script: string; readonly event: HarnessTriggerEvent }
  readonly harnessCheckSubAgent?: { readonly persona: string; readonly event: HarnessTriggerEvent }
}

const NAME_LIMIT = 64
const NAME_CHARACTER = /[\p{L}\p{N}._-]/u

export function displayName(value: string): string {
  const kept = [...value].filter((character) => NAME_CHARACTER.test(character)).join("")
  return kept.slice(0, NAME_LIMIT) || "unnamed"
}

export function triggerEventText(event: HarnessTriggerEvent): string {
  switch (event) {
    case "file_changed":
      return "after a file changed"
    case "subagent_finished":
      return "after a sub-agent finished"
    case "check_failed":
      return "after a check failed"
    case "before_finish":
      return "after finishing"
  }
}

export function attemptText(index: number): string {
  return index === 0 ? "Improvement base attempt" : `Improvement attempt ${index}`
}

export function requestLabels(request: LabelledRequest): string[] {
  const { probe, harnessCheck, harnessCheckSubAgent } = request
  return [
    ...(probe ? [attemptText(probe.index)] : []),
    ...(harnessCheck
      ? [`Harness check \`${displayName(harnessCheck.script)}\` ${triggerEventText(harnessCheck.event)}`]
      : []),
    ...(harnessCheckSubAgent
      ? [
          `Sub-agent \`${displayName(harnessCheckSubAgent.persona)}\` started by a harness check ${triggerEventText(harnessCheckSubAgent.event)}`,
        ]
      : []),
  ]
}

export function labelledSentence(request: LabelledRequest, predicate: string): string {
  const labels = requestLabels(request)
  const subject = askingSubject(request.agent ? { agent: displayName(request.agent) } : {})
  const sentence = `${subject} ${predicate}.`
  return labels.length > 0 ? `${labels.join(" · ")}: ${sentence}` : sentence
}

export function approvalAsk(request: LabelledRequest, ask: string): string {
  return labelledSentence(request, `wants to ${ask}`)
}
