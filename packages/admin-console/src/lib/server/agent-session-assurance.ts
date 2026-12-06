import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { SessionAssurance } from "#lib/session-assurance.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import { decodeJwtPayload } from "#lib/server/jwt-decode.ts"
import { bearerFromAuthorization } from "#lib/server/bearer.ts"
import { auditLogSessionAssuranceChange, auditLogSessionAssurancePending } from "#lib/server/audit.ts"
import { AssuranceDecision } from "./agent-session-assurance-decision"
import { AssuranceIssuers } from "./agent-session-assurance-issuers"

export namespace AgentSessionAssurance {
  export type Observed = AssuranceDecision.Observed
  export const LOCAL_ISSUER = AssuranceIssuers.LOCAL
  export const MAX_ISSUERS = AssuranceIssuers.MAX_ISSUERS
  const FRESH_TOKEN_MS = 10 * 60 * 1000

  export type Status = {
    readonly level: SessionAssurance.Level
    readonly observed: boolean
    readonly pinned: boolean
    readonly pendingDowngrade: { readonly observations: number; readonly since: string } | null
  }

  export type IssuerChange = AssuranceDecision.Change & { readonly issuer: string }
  export type PinChange = {
    readonly issuer: string
    readonly from: boolean
    readonly to: boolean
    readonly unobserved: boolean
  }
  export type PinRefusal = AssuranceDecision.PinRefusal | "identity_provider_required"

  function bearerToken(authorization: string | null | undefined): string | undefined {
    return bearerFromAuthorization(authorization) ?? undefined
  }

  function safeClaims(token: string | undefined): Record<string, unknown> {
    if (!token) return {}
    try {
      return decodeJwtPayload(token)
    } catch {
      return {}
    }
  }

  export function observe(authorization: string | null | undefined): Observed | null {
    const level = SessionAssurance.fromIdToken(bearerToken(authorization))
    return level === "unknown" ? null : level
  }

  export function issuerOf(authorization: string | null | undefined, localIssuer: string | null): string | null {
    const iss = safeClaims(bearerToken(authorization)).iss
    if (typeof iss !== "string" || !AssuranceIssuers.validIssuer(iss) || iss === LOCAL_ISSUER) return null
    return iss === localIssuer ? LOCAL_ISSUER : iss
  }

  export function context(
    authorization: string | null | undefined,
    freshSignIn: boolean,
    now: number,
  ): AssuranceDecision.Context {
    const token = bearerToken(authorization)
    const claims = safeClaims(token)
    const subject = typeof claims.sub === "string" ? claims.sub : (token ?? "")
    const issuedAt = typeof claims.iat === "number" ? claims.iat * 1000 : 0
    const interactive = freshSignIn && Math.abs(now - issuedAt) <= FRESH_TOKEN_MS
    return { subject: AssuranceDecision.subjectKey(subject), interactive, nowMs: now }
  }

  const STATE_COLUMNS = {
    agentSessionAssuranceIssuers: tenantTable.agentSessionAssuranceIssuers,
    agentSessionAssurancePinned: tenantTable.agentSessionAssurancePinned,
    agentSessionAssurancePinnedIssuer: tenantTable.agentSessionAssurancePinnedIssuer,
  }

  type StateRow = {
    readonly agentSessionAssuranceIssuers: unknown
    readonly agentSessionAssurancePinned: boolean
    readonly agentSessionAssurancePinnedIssuer: string | null
  }

  const EMPTY: AssuranceIssuers.Row = { issuers: {}, pinned: false, pinnedIssuer: null }

  function toRow(row: StateRow | undefined): AssuranceIssuers.Row | null {
    if (!row) return null
    return {
      issuers: row.agentSessionAssuranceIssuers,
      pinned: row.agentSessionAssurancePinned,
      pinnedIssuer: row.agentSessionAssurancePinnedIssuer,
    }
  }

  async function loadRow(where: ReturnType<typeof eq>): Promise<AssuranceIssuers.Row | null> {
    const [row] = await db().select(STATE_COLUMNS).from(tenantTable).where(where).limit(1)
    return toRow(row)
  }

  async function mutate<T>(
    tenantId: string,
    decide: (row: AssuranceIssuers.Row) => { next?: AssuranceIssuers.Row; result: T },
  ): Promise<T> {
    return db().transaction(async (tx) => {
      const [selected] = await tx
        .select(STATE_COLUMNS)
        .from(tenantTable)
        .where(eq(tenantTable.id, tenantId))
        .for("update")
      const row = toRow(selected)
      const current = row ?? EMPTY
      const { next, result } = decide(current)
      if (row && next && JSON.stringify(next) !== JSON.stringify(current)) {
        await tx
          .update(tenantTable)
          .set({
            agentSessionAssuranceIssuers: next.issuers,
            agentSessionAssurancePinned: next.pinned,
            agentSessionAssurancePinnedIssuer: next.pinnedIssuer,
          })
          .where(eq(tenantTable.id, tenantId))
      }
      return result
    })
  }

  function storing(row: AssuranceIssuers.Row, issuer: string, state: AssuranceDecision.State): AssuranceIssuers.Row {
    return { ...row, issuers: AssuranceIssuers.withState(AssuranceIssuers.parse(row.issuers), issuer, state, nowMs()) }
  }

  export async function recordObservation(
    tenantId: string,
    issuer: string,
    observed: Observed | null,
    observation: AssuranceDecision.Context,
  ): Promise<IssuerChange | undefined> {
    if (!observed) return undefined
    const outcome = await mutate(tenantId, (row) => {
      const before = AssuranceIssuers.stateFor(row, issuer, issuer)
      const decided = AssuranceDecision.decide(before, observed, observation)
      const unchanged = before.level !== "unknown" && JSON.stringify(decided.next) === JSON.stringify(before)
      return { next: unchanged ? undefined : storing(row, issuer, decided.next), result: decided }
    })
    const change = outcome.change ? { issuer, ...outcome.change } : undefined
    if (change) await auditLogSessionAssuranceChange({ tenantId, ...change })
    if (outcome.alert) {
      await auditLogSessionAssurancePending({
        tenantId,
        issuer,
        level: outcome.next.level,
        pinned: outcome.next.pinned,
      })
    }
    return change
  }

  export async function readForAgents(
    tenantId: string,
    issuer: string | null,
    currentIssuer: string | null,
  ): Promise<SessionAssurance.Level> {
    if (issuer === LOCAL_ISSUER) return "idp_auth_time"
    const row = await loadRow(eq(tenantTable.id, tenantId))
    if (!row || issuer === null) return "unknown"
    return AssuranceDecision.levelForAgents(AssuranceIssuers.stateFor(row, issuer, currentIssuer))
  }

  export async function status(tenantId: string, currentIssuer: string | null): Promise<Status> {
    const row = (await loadRow(eq(tenantTable.id, tenantId))) ?? EMPTY
    const state = AssuranceIssuers.stateFor(row, currentIssuer, currentIssuer)
    return {
      level: state.level,
      observed: state.level !== "unknown",
      pinned: state.pinned,
      pendingDowngrade: state.pending
        ? { observations: state.pending.subjects.length, since: new Date(state.pending.firstAt).toISOString() }
        : null,
    }
  }

  export async function absoluteTimeoutHours(tenantId: string): Promise<number> {
    const [row] = await db()
      .select({ hours: tenantTable.agentAbsoluteTimeoutHours })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    return SessionTimeoutPolicy.agentAbsoluteHours(row?.hours)
  }

  export async function readDeployment(
    currentIssuer: string | null,
  ): Promise<{ assurance: SessionAssurance.Level; requireAuthTime: boolean }> {
    const row = await loadRow(eq(tenantTable.isDeploymentTenant, true))
    if (!row || currentIssuer === null) return { assurance: "unknown", requireAuthTime: false }
    const state = AssuranceIssuers.stateFor(row, currentIssuer, currentIssuer)
    return { assurance: state.level, requireAuthTime: AssuranceDecision.requireAuthTime(state) }
  }

  export async function confirmDowngrade(
    tenantId: string,
    currentIssuer: string | null,
  ): Promise<IssuerChange | "nothing_pending" | "pinned"> {
    if (currentIssuer === null) return "nothing_pending"
    return mutate<IssuerChange | "nothing_pending" | "pinned">(tenantId, (row) => {
      const outcome = AssuranceDecision.confirmDowngrade(AssuranceIssuers.stateFor(row, currentIssuer, currentIssuer))
      if (typeof outcome === "string" || !outcome.change) {
        return { result: typeof outcome === "string" ? outcome : ("nothing_pending" as const) }
      }
      return { next: storing(row, currentIssuer, outcome.next), result: { issuer: currentIssuer, ...outcome.change } }
    })
  }

  function unpinned(
    row: AssuranceIssuers.Row,
    currentIssuer: string | null,
  ): { next?: AssuranceIssuers.Row; result: PinChange | PinRefusal } {
    if (!row.pinned) return { result: "unchanged" }
    const issuer = row.pinnedIssuer ?? currentIssuer ?? LOCAL_ISSUER
    return {
      next: { ...row, pinned: false, pinnedIssuer: null },
      result: { issuer, from: true, to: false, unobserved: false },
    }
  }

  export async function setPinned(
    tenantId: string,
    currentIssuer: string | null,
    pinned: boolean,
    acknowledgeUnobserved: boolean,
  ): Promise<PinChange | PinRefusal> {
    return mutate<PinChange | PinRefusal>(tenantId, (row) => {
      if (!pinned) return unpinned(row, currentIssuer)
      if (currentIssuer === null) return { result: "identity_provider_required" }
      const state = AssuranceIssuers.stateFor(row, currentIssuer, currentIssuer)
      const outcome = AssuranceDecision.pin(state, true, acknowledgeUnobserved)
      if (typeof outcome === "string") return { result: outcome }
      return {
        next: { ...row, pinned: true, pinnedIssuer: currentIssuer },
        result: { issuer: currentIssuer, from: false, to: true, unobserved: outcome.unobserved },
      }
    })
  }
}
