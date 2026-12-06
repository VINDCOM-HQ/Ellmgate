import { z } from "zod"
import { AssuranceDecision } from "./agent-session-assurance-decision"

export namespace AssuranceIssuers {
  export const LOCAL = "local"
  export const MAX_ISSUERS = 8
  export const MAX_ISSUER_LENGTH = 512

  const Pending = z.object({
    subjects: z.array(z.string().max(128)).max(AssuranceDecision.MAX_PENDING_SUBJECTS),
    firstAt: z.number().int().nonnegative(),
  })

  const Entry = z.object({
    level: z.enum(["idp_auth_time", "engine_tracked"]),
    pending: z.unknown().optional(),
    observedAt: z.number().int().nonnegative().optional(),
  })

  export type Stored = {
    readonly level: AssuranceDecision.Observed
    readonly pending: AssuranceDecision.Pending | null
    readonly observedAt: number
  }

  export type Map = Readonly<Record<string, Stored>>

  export type Row = {
    readonly issuers: unknown
    readonly pinned: boolean
    readonly pinnedIssuer: string | null
  }

  export function validIssuer(issuer: string): boolean {
    return issuer.length > 0 && issuer.length <= MAX_ISSUER_LENGTH
  }

  function parsedEntry(value: unknown): Stored | null {
    const entry = Entry.safeParse(value)
    if (!entry.success) return null
    const pending = Pending.safeParse(entry.data.pending)
    return {
      level: entry.data.level,
      pending: pending.success ? pending.data : null,
      observedAt: entry.data.observedAt ?? 0,
    }
  }

  export function parse(value: unknown): Map {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).flatMap(([issuer, raw]) => {
        const entry = validIssuer(issuer) ? parsedEntry(raw) : null
        return entry === null ? [] : [[issuer, entry] as const]
      }),
    )
  }

  export function pinnedFor(row: Row, issuer: string | null, currentIssuer: string | null): boolean {
    if (!row.pinned || issuer === null || issuer !== currentIssuer) return false
    return (row.pinnedIssuer ?? currentIssuer) === issuer
  }

  export function stateFor(row: Row, issuer: string | null, currentIssuer: string | null): AssuranceDecision.State {
    const entry = issuer === null ? undefined : parse(row.issuers)[issuer]
    return {
      level: entry?.level ?? "unknown",
      pinned: pinnedFor(row, issuer, currentIssuer),
      pending: entry?.pending ?? null,
    }
  }

  export function withState(map: Map, issuer: string, state: AssuranceDecision.State, nowMs: number): Map {
    if (state.level === "unknown") return map
    const next = { ...map, [issuer]: { level: state.level, pending: state.pending, observedAt: nowMs } }
    const newestFirst = Object.entries(next).sort(([, a], [, b]) => b.observedAt - a.observedAt)
    return Object.fromEntries(newestFirst.slice(0, MAX_ISSUERS))
  }
}
