import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
import { microCentsToUsdInput, parseBudgetInteger, parseBudgetUsd } from "#lib/gateway-budget-form.ts"

export { microCentsToUsdInput }

export type LimitTarget = "global" | "role" | "department"
export type LimitPeriod = "daily" | "monthly"
export type LimitKind = "tokens" | "cost" | "both"

export interface TokenLimitFormValues {
  name: string
  target: LimitTarget
  roleId: string
  departmentId: string
  period: LimitPeriod
  limitType: LimitKind
  maxTokens: string
  maxCostUsd: string
  startsAt: string
  endsAt: string
  enabled: boolean
}

export interface TokenLimitRecord {
  name: string
  target: string
  roleId?: string | null
  departmentId?: string | null
  period: string
  limitType: string
  maxTokens?: number | null
  maxCostMicroCents?: number | null
  startsAt: string
  endsAt?: string | null
  enabled: boolean
}

export type TokenLimitPayloadResult = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string }

const UTC_INPUT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

export function isoToUtcInput(iso: string | null | undefined): string {
  if (!iso) return ""
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 16)
}

export function utcInputToIso(value: string): string | null {
  const text = value.trim()
  if (!UTC_INPUT_PATTERN.test(text)) return null
  const parsed = new Date(`${text}:00.000Z`)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

export function emptyTokenLimitForm(now: Date = new Date()): TokenLimitFormValues {
  return {
    name: "",
    target: "global",
    roleId: "",
    departmentId: "",
    period: "monthly",
    limitType: "tokens",
    maxTokens: "",
    maxCostUsd: "",
    startsAt: isoToUtcInput(now.toISOString()),
    endsAt: "",
    enabled: true,
  }
}

export function tokenLimitFormFromRecord(limit: TokenLimitRecord): TokenLimitFormValues {
  return {
    name: limit.name,
    target: limit.target === "role" || limit.target === "department" ? limit.target : "global",
    roleId: limit.roleId ?? "",
    departmentId: limit.departmentId ?? "",
    period: limit.period === "daily" ? "daily" : "monthly",
    limitType: limit.limitType === "cost" || limit.limitType === "both" ? limit.limitType : "tokens",
    maxTokens: limit.maxTokens ? String(limit.maxTokens) : "",
    maxCostUsd: microCentsToUsdInput(limit.maxCostMicroCents),
    startsAt: isoToUtcInput(limit.startsAt),
    endsAt: isoToUtcInput(limit.endsAt),
    enabled: limit.enabled,
  }
}

export function buildTokenLimitPayload(form: TokenLimitFormValues): TokenLimitPayloadResult {
  const name = form.name.trim()
  if (!name) return { ok: false, error: "Enter a name for the limit." }
  if (form.target === "role" && !form.roleId) return { ok: false, error: "Choose a role." }
  if (form.target === "department" && !form.departmentId) return { ok: false, error: "Choose a department." }

  const startsAt = utcInputToIso(form.startsAt)
  if (!startsAt) return { ok: false, error: "Enter a valid start date (UTC)." }
  const endsAt = form.endsAt.trim() ? utcInputToIso(form.endsAt) : null
  if (form.endsAt.trim() && !endsAt) return { ok: false, error: "Enter a valid end date (UTC)." }
  if (endsAt && new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    return { ok: false, error: "The end date must be after the start date." }
  }

  const wantsTokens = form.limitType === "tokens" || form.limitType === "both"
  const wantsCost = form.limitType === "cost" || form.limitType === "both"

  let maxTokens: number | null = null
  let maxCostMicroCents: number | null = null
  try {
    maxTokens = wantsTokens ? parseBudgetInteger(form.maxTokens) : null
    maxCostMicroCents = wantsCost ? parseBudgetUsd(form.maxCostUsd) : null
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid limit value." }
  }
  if (wantsTokens && maxTokens === null) return { ok: false, error: "Enter a maximum token count." }
  if (wantsCost && maxCostMicroCents === null) return { ok: false, error: "Enter a maximum cost in USD." }

  return {
    ok: true,
    payload: {
      name,
      target: form.target,
      roleId: form.target === "role" ? form.roleId : null,
      departmentId: form.target === "department" ? form.departmentId : null,
      period: form.period,
      limitType: form.limitType,
      maxTokens,
      maxCostMicroCents,
      startsAt,
      endsAt,
      enabled: form.enabled,
    },
  }
}

export async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    return errorMessageOf(await response.json(), fallback)
  } catch {
    return fallback
  }
}

export type TokenLimitStatus = "Active" | "Disabled" | "Scheduled" | "Ended"

export function tokenLimitStatus(
  limit: Pick<TokenLimitRecord, "enabled" | "startsAt" | "endsAt">,
  now: Date = new Date(),
): TokenLimitStatus {
  if (!limit.enabled) return "Disabled"
  if (new Date(limit.startsAt).getTime() > now.getTime()) return "Scheduled"
  if (limit.endsAt && new Date(limit.endsAt).getTime() <= now.getTime()) return "Ended"
  return "Active"
}

export type TokenLimitTargetNames = {
  roles: ReadonlyMap<string, string>
  departments: ReadonlyMap<string, string>
}

export function tokenLimitTargetLabel(
  limit: Pick<TokenLimitRecord, "target" | "roleId" | "departmentId">,
  names: TokenLimitTargetNames,
): string {
  if (limit.target === "role") return `Role: ${limit.roleId ? (names.roles.get(limit.roleId) ?? limit.roleId) : "unknown"}`
  if (limit.target === "department") {
    return `Department: ${limit.departmentId ? (names.departments.get(limit.departmentId) ?? limit.departmentId) : "unknown"}`
  }
  return "Global"
}

export function tokenLimitTypeLabel(limitType: string): string {
  if (limitType === "cost") return "Cost"
  if (limitType === "both") return "Tokens and cost"
  return "Tokens"
}
