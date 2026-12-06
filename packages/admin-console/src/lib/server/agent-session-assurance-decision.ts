import { createHash } from "node:crypto"
import type { SessionAssurance } from "#lib/session-assurance.ts"

export namespace AssuranceDecision {
  export const WINDOW_MS = 7 * 24 * 60 * 60 * 1000
  export const MAX_PENDING_SUBJECTS = 16

  export type Observed = "idp_auth_time" | "engine_tracked"
  export type Pending = { readonly subjects: readonly string[]; readonly firstAt: number }
  export type State = {
    readonly level: SessionAssurance.Level
    readonly pinned: boolean
    readonly pending: Pending | null
  }
  export type Context = { readonly subject: string; readonly interactive: boolean; readonly nowMs: number }
  export type Cause = "observed" | "administrator"
  export type Change = { readonly from: SessionAssurance.Level; readonly to: Observed; readonly cause: Cause }
  export type Alert = "downgrade_pending"
  export type Outcome = { readonly next: State; readonly change?: Change; readonly alert?: Alert }

  export function subjectKey(subject: string): string {
    return createHash("sha256").update(subject).digest("hex")
  }

  function withObservation(pending: Pending | null, context: Context): Pending {
    const current = pending && context.nowMs - pending.firstAt <= WINDOW_MS ? pending : null
    const subjects = current?.subjects.includes(context.subject)
      ? current.subjects
      : [...(current?.subjects ?? []), context.subject].slice(-MAX_PENDING_SUBJECTS)
    return { subjects, firstAt: current?.firstAt ?? context.nowMs }
  }

  export function decide(state: State, observed: Observed, context: Context): Outcome {
    if (observed === "idp_auth_time") {
      const next: State = { ...state, level: "idp_auth_time", pending: null }
      return state.level === "idp_auth_time"
        ? { next }
        : { next, change: { from: state.level, to: observed, cause: "observed" } }
    }
    if (state.level !== "idp_auth_time") {
      const next: State = { ...state, level: "engine_tracked", pending: null }
      return state.level === "engine_tracked"
        ? { next }
        : { next, change: { from: state.level, to: observed, cause: "observed" } }
    }
    if (!context.interactive) return { next: state }
    const pending = withObservation(state.pending, context)
    const started = !state.pending || state.pending.firstAt !== pending.firstAt
    return started ? { next: { ...state, pending }, alert: "downgrade_pending" } : { next: { ...state, pending } }
  }

  export function confirmDowngrade(state: State): Outcome | "nothing_pending" | "pinned" {
    if (!state.pending || state.level !== "idp_auth_time") return "nothing_pending"
    if (state.pinned) return "pinned"
    return {
      next: { ...state, level: "engine_tracked", pending: null },
      change: { from: state.level, to: "engine_tracked", cause: "administrator" },
    }
  }

  export type PinOutcome = { readonly next: State; readonly unobserved: boolean }
  export type PinRefusal = "not_idp_auth_time" | "idp_auth_time_unobserved" | "unchanged"

  export function pin(state: State, pinned: boolean, acknowledgeUnobserved: boolean): PinOutcome | PinRefusal {
    if (state.pinned === pinned) return "unchanged"
    const unobserved = pinned && state.level === "unknown"
    if (pinned && state.level === "engine_tracked") return "not_idp_auth_time"
    if (unobserved && !acknowledgeUnobserved) return "idp_auth_time_unobserved"
    return { next: { ...state, pinned }, unobserved }
  }

  export function levelForAgents(state: State): SessionAssurance.Level {
    return state.pinned ? "idp_auth_time" : state.level
  }

  export function requireAuthTime(state: State): boolean {
    return state.pinned || state.level === "idp_auth_time"
  }
}
