import { eq } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"
import {
  assignRuleIds,
  carriesRuleIds,
  storedRuleIds,
  type RuleIdGenerator,
  type RuleIdProblem,
  type RuleRecord,
} from "./policy-rule-ids"

export type RuleIdChanges = { readonly added: readonly string[]; readonly removed: readonly string[] }

async function otherPoliciesRuleIds(tenantId: string, policyId: string | null): Promise<ReadonlySet<string>> {
  const rows = await db()
    .select({ id: policyTable.id, rules: policyTable.rules })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
  return new Set(rows.filter((row) => row.id !== policyId).flatMap((row) => storedRuleIds(row.rules)))
}

export function ruleIdTaken(index: number): ApiError {
  return new ApiError(
    409,
    `Rule ${index + 1} carries the id of a rule in another policy. Leave ruleId out to add a new rule.`,
    "policy_rule_id_taken",
    { details: { rule: index } },
  )
}

function problemError(problem: RuleIdProblem, others: ReadonlySet<string>): ApiError {
  const field = `rules.${problem.index}.ruleId`
  if (problem.reason === "repeated") {
    return validationError(field, "Repeats the rule id of an earlier rule. Each rule keeps its own id.")
  }
  if (others.has(problem.ruleId)) return ruleIdTaken(problem.index)
  return validationError(field, "Not a rule of this policy. Leave ruleId out to add a new rule.")
}

export async function rulesWithIds(
  tenantId: string,
  policyId: string | null,
  type: string,
  rules: readonly Record<string, unknown>[],
  stored: unknown,
  generate?: RuleIdGenerator,
): Promise<Record<string, unknown>[]> {
  if (!carriesRuleIds(type) || rules.length === 0) return [...rules]
  const assignment = assignRuleIds(rules, Array.isArray(stored) ? stored : [], generate)
  const others = await otherPoliciesRuleIds(tenantId, policyId)
  const [problem] = assignment.problems
  if (problem) throw problemError(problem, others)
  const clash = assignment.rules.findIndex((rule: RuleRecord) => others.has(String(rule.ruleId)))
  if (clash >= 0) throw ruleIdTaken(clash)
  return assignment.rules.map((rule) => ({ ...rule }))
}

export function ruleIdChanges(before: unknown, after: unknown): RuleIdChanges {
  const previous = storedRuleIds(before)
  const next = storedRuleIds(after)
  return {
    added: next.filter((ruleId) => !previous.includes(ruleId)),
    removed: previous.filter((ruleId) => !next.includes(ruleId)),
  }
}

export function ruleIdAuditDetails(before: unknown, after: unknown): { ruleIds?: RuleIdChanges } {
  const changes = ruleIdChanges(before, after)
  return changes.added.length === 0 && changes.removed.length === 0 ? {} : { ruleIds: changes }
}
