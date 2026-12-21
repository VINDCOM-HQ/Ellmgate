import type { TriggerSubject } from "#lib/harness-audit-actions.ts"
import { formatCost, type UsageDayRow } from "#lib/utils/usage-metrics.ts"
import { TRIGGER_ACTIONS, TRIGGER_EVENTS } from "./trigger-labels"

export namespace PersonaActivityView {
  export type Totals = {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly reasoningTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly costMicroCents: number
    readonly requestCount: number
  }

  export type Person = { readonly label: string; readonly costMicroCents: number; readonly requestCount: number }

  export type Usage = {
    readonly range: { readonly from: string; readonly to: string }
    readonly total: Totals
    readonly unattributed: Totals
    readonly period: Totals
    readonly daily: readonly UsageDayRow[]
    readonly people: readonly Person[]
    readonly peopleCount: number
  }

  export type TriggerResult = {
    readonly id: string
    readonly at: string
    readonly outcome: "fired" | "refused"
    readonly subject: TriggerSubject
    readonly code: string | null
    readonly actor: string
  }

  export type Triggers = {
    readonly configured: number
    readonly results: readonly TriggerResult[]
    readonly fullDetail: boolean
  }

  export type Tone = "green" | "amber" | "red" | "gray"

  export type TriggerRow = {
    readonly when: string
    readonly what: string
    readonly name: string
    readonly outcome: "Ran" | "Refused"
    readonly tone: Tone
    readonly code: string | null
    readonly reason: string | null
  }

  const CODE_REASONS: Readonly<Record<string, string>> = {
    passed: "The check passed",
    failed: "The check failed",
    delegated: "A sub-agent took the check",
    reminded: "The reminder was added",
    limit: "Too many trigger actions in one step or turn",
    digest_mismatch: "The script did not match its signed fingerprint",
    unknown_script: "The harness names no such script",
    stage_failed: "The script could not be prepared",
    unsupported_shell: "The person's shell cannot run check scripts",
    denied: "Policy refused it",
    rejected: "The person declined it",
    not_run: "It could not run",
    delegation_refused: "The sub-agent could not be started",
    stopped: "The turn was stopped",
  }

  const ATTENTION = new Set(["failed"])

  function toneOf(result: TriggerResult): Tone {
    if (result.outcome === "refused") return "red"
    return result.code && ATTENTION.has(result.code) ? "amber" : "green"
  }

  function labelOf(list: readonly { value: string; label: string }[], value: string): string {
    return list.find((entry) => entry.value === value)?.label ?? value
  }

  export function triggerRow(result: TriggerResult): TriggerRow {
    return {
      when: labelOf(TRIGGER_EVENTS, result.subject.event),
      what: labelOf(TRIGGER_ACTIONS, result.subject.action),
      name: result.subject.name,
      outcome: result.outcome === "fired" ? "Ran" : "Refused",
      tone: toneOf(result),
      code: result.code,
      reason: result.code ? (CODE_REASONS[result.code] ?? null) : null,
    }
  }

  export function spend(totals: Totals | undefined): { cost: string; requests: string } | null {
    if (!totals || (totals.requestCount === 0 && totals.costMicroCents === 0)) return null
    return {
      cost: formatCost(totals.costMicroCents),
      requests: `${totals.requestCount.toLocaleString()} ${totals.requestCount === 1 ? "request" : "requests"}`,
    }
  }

  export const REPORTED_BY_CLIENT =
    "Desktop, TUI and VS Code report the persona themselves and the gateway records the name as sent, so their attribution is client-reported, not verified."

  export function coverageLine(unattributed: Totals, period: Totals): string | null {
    if (unattributed.costMicroCents <= 0 || period.costMicroCents <= 0) return null
    const share = Math.round((unattributed.costMicroCents / period.costMicroCents) * 100)
    return `${share}% of all spend in this period carries no persona: usage recorded before clients reported one, or from a client that sends none.`
  }
}
