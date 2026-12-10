import { flattenPolicyRules } from "#lib/server/agent-utils.ts"
import { bySpecificity } from "#lib/server/rule-specificity.ts"
import { SCOPE_RANK, policyScopeFor, type PolicyCaller } from "#lib/policy-targeting.ts"
import {
  deliveredRuleIds,
  derivedRuleId,
  distinctRuleIds,
  ruleContentKey,
  toolPermissionRuleId,
} from "#lib/server/policy-rule-ids.ts"

export type ScopedToolPermissionRow = {
  readonly id?: string
  readonly roleId: string
  readonly toolId: string
  readonly pattern: string | null
  readonly action: string
  readonly priority: number | null
}

export type ScopedPolicyRow = {
  readonly id?: string
  readonly enabled: boolean
  readonly roleIds: readonly string[] | null
  readonly userIds?: readonly string[] | null
  readonly priority: number | null
  readonly rules: unknown
}

export type { PolicyCaller, PolicyScope } from "#lib/policy-targeting.ts"
export { isGlobalPolicy, policyScopeFor } from "#lib/policy-targeting.ts"

export type DirectToolRule = {
  readonly ruleId?: string
  readonly permission: string
  readonly pattern: string
  readonly action: string
}

export type ScopedRule = ReturnType<typeof flattenPolicyRules>[number] | DirectToolRule

export type IdentifiedRule = ScopedRule & { readonly ruleId: string }

export function policyAppliesTo(policy: ScopedPolicyRow, caller: PolicyCaller): boolean {
  return policy.enabled && policyScopeFor(policy, caller) !== null
}

export function applicablePolicies<T extends ScopedPolicyRow>(policies: readonly T[], caller: PolicyCaller): T[] {
  return policies
    .flatMap((policy, index) => {
      const scope = policy.enabled ? policyScopeFor(policy, caller) : null
      return scope === null ? [] : [{ policy, index, rank: SCOPE_RANK[scope] }]
    })
    .sort((a, b) => (a.policy.priority ?? 0) - (b.policy.priority ?? 0) || a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.policy)
}

const ACTION_SEVERITY: Readonly<Record<string, number>> = {
  allow: 0,
  ask_allow_session: 1,
  ask: 2,
  ask_every_time: 3,
  deny: 4,
}

function severityOf(action: string): number {
  return ACTION_SEVERITY[action] ?? ACTION_SEVERITY.deny
}

function stricterAction(first: string, second: string): string {
  return severityOf(second) > severityOf(first) ? second : first
}

export function applicableToolPermissionRows<T extends ScopedToolPermissionRow>(
  rows: readonly T[],
  roleIds: readonly string[],
): T[] {
  return rows
    .filter((row) => roleIds.includes(row.roleId))
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        (a.row.priority ?? 0) - (b.row.priority ?? 0) ||
        severityOf(a.row.action) - severityOf(b.row.action) ||
        a.index - b.index,
    )
    .map((entry) => entry.row)
}

function ruleKey(rule: ScopedRule): string {
  const intent = "intent" in rule ? rule : undefined
  return JSON.stringify([
    rule.permission,
    rule.pattern,
    intent?.intent ?? null,
    intent?.pathPattern ?? null,
    intent?.recursive ?? null,
    intent?.force ?? null,
    intent?.urlPattern ?? null,
    intent?.envPattern ?? null,
  ])
}

function lastActionByKey(rules: readonly ScopedRule[]): ReadonlyMap<string, string> {
  return new Map(rules.map((rule) => [ruleKey(rule), rule.action] as const))
}

function strictestShared(members: readonly (readonly ScopedRule[])[]): ReadonlyMap<string, string> {
  const perMember = members.map(lastActionByKey)
  const counts = perMember.reduce<ReadonlyMap<string, number>>(
    (acc, actions) => new Map([...acc, ...[...actions.keys()].map((key) => [key, (acc.get(key) ?? 0) + 1] as const)]),
    new Map(),
  )
  return perMember.reduce<ReadonlyMap<string, string>>(
    (acc, actions) =>
      new Map([
        ...acc,
        ...[...actions.entries()]
          .filter(([key]) => (counts.get(key) ?? 0) > 1)
          .map(([key, action]) => [key, stricterAction(acc.get(key) ?? action, action)] as const),
      ]),
    new Map(),
  )
}

type PlacedRule = { readonly rule: ScopedRule; readonly member: number; readonly order: number; readonly at: number }

function globsOverlap(first: string, second: string): boolean {
  const lastRow = Array.from(
    { length: second.length + 1 },
    (_, j) => j === second.length || [...second.slice(j)].every((c) => c === "*"),
  )
  const rows = [...first].reduceRight<readonly boolean[]>((below, symbol) => {
    const row = [...second].reduceRight<readonly boolean[]>(
      (right, other, j) => {
        const next = right[0] ?? false
        const reached =
          symbol === "*"
            ? (below[j] ?? false) || next
            : other === "*"
              ? next || (below[j] ?? false)
              : (symbol === other || symbol === "?" || other === "?") && (below[j + 1] ?? false)
        return [reached, ...right]
      },
      [symbol === "*" && (below[second.length] ?? false)],
    )
    return row
  }, lastRow)
  return rows[0] ?? false
}

const OPTIONAL_ARGUMENTS_SUFFIX = " *"

function patternVariants(pattern: string): readonly string[] {
  return pattern.endsWith(OPTIONAL_ARGUMENTS_SUFFIX)
    ? [pattern, pattern.slice(0, -OPTIONAL_ARGUMENTS_SUFFIX.length)]
    : [pattern]
}

function patternsOverlap(first: string, second: string): boolean {
  return patternVariants(first).some((left) => patternVariants(second).some((right) => globsOverlap(left, right)))
}

function intentOf(rule: ScopedRule): string | null {
  return "intent" in rule && typeof rule.intent === "string" ? rule.intent : null
}

function rulesInteract(first: ScopedRule, second: ScopedRule): boolean {
  const intent = intentOf(first)
  if (intent !== intentOf(second)) return false
  if (!globsOverlap(first.permission, second.permission)) return false
  return intent !== null || patternsOverlap(first.pattern, second.pattern)
}

function mustPrecede(first: PlacedRule, second: PlacedRule): boolean {
  if (first.member === second.member) return first.order < second.order
  if (!rulesInteract(first.rule, second.rule)) return false
  return severityOf(first.rule.action) < severityOf(second.rule.action)
}

function connected(first: PlacedRule, second: PlacedRule): boolean {
  return first.member === second.member || rulesInteract(first.rule, second.rule)
}

function interactionComponents(placed: readonly PlacedRule[]): PlacedRule[][] {
  return placed.reduce<PlacedRule[][]>((components, entry) => {
    const touching = components.filter((component) => component.some((other) => connected(other, entry)))
    const apart = components.filter((component) => !touching.includes(component))
    return [...apart, [...touching.flat(), entry]]
  }, [])
}

function severityOrder(component: readonly PlacedRule[]): PlacedRule[] {
  return [...component].sort(
    (a, b) => severityOf(a.rule.action) - severityOf(b.rule.action) || a.member - b.member || a.order - b.order,
  )
}

function constrainedOrder(component: readonly PlacedRule[]): PlacedRule[] | null {
  const step = (done: readonly PlacedRule[], left: readonly PlacedRule[]): PlacedRule[] | null => {
    if (left.length === 0) return [...done]
    const ready = left
      .filter((entry) => !left.some((other) => other !== entry && mustPrecede(other, entry)))
      .sort((a, b) => a.at - b.at)[0]
    if (ready === undefined) return null
    return step(
      [...done, ready],
      left.filter((entry) => entry !== ready),
    )
  }
  return step([], component)
}

function componentOrder(component: readonly PlacedRule[]): PlacedRule[] {
  const members = new Set(component.map((entry) => entry.member))
  if (members.size < 2) return [...component].sort((a, b) => a.at - b.at)
  return constrainedOrder(component) ?? severityOrder(component)
}

function severityOrderedRules(members: readonly (readonly ScopedRule[])[]): ScopedRule[] {
  const placed: PlacedRule[] = members
    .flatMap((rules, member) => rules.map((rule, order) => ({ rule, member, order })))
    .map((entry, at) => ({ ...entry, at }))
  return interactionComponents(placed)
    .flatMap((component) => {
      const slots = component.map((entry) => entry.at).sort((a, b) => a - b)
      return componentOrder(component).map((entry, index) => ({ rule: entry.rule, at: slots[index] ?? entry.at }))
    })
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.rule)
}

function resolveTiedMembers(members: readonly (readonly ScopedRule[])[]): ScopedRule[] {
  const shared = strictestShared(members)
  return severityOrderedRules(members).map((rule) => {
    const action = shared.get(ruleKey(rule))
    return action === undefined ? rule : { ...rule, action }
  })
}

function groupConsecutive<T>(items: readonly T[], tieOf: (item: T) => string): T[][] {
  return items
    .reduce<{ readonly key: string; readonly items: T[] }[]>((groups, item) => {
      const key = tieOf(item)
      const last = groups.at(-1)
      return last?.key === key
        ? [...groups.slice(0, -1), { key, items: [...last.items, item] }]
        : [...groups, { key, items: [item] }]
    }, [])
    .map((group) => group.items)
}

function isLiteralRule(rule: ScopedRule): boolean {
  return intentOf(rule) === null
}

function specificityOrdered(rules: readonly ScopedRule[]): ScopedRule[] {
  const literal = rules.filter(isLiteralRule)
  return [...bySpecificity(literal), ...rules.filter((rule) => !isLiteralRule(rule))]
}

function tiedPolicyRules(policies: readonly ScopedPolicyRow[], caller: PolicyCaller): ScopedRule[] {
  const tieOf = (policy: ScopedPolicyRow): string => `${policy.priority ?? 0}:${policyScopeFor(policy, caller)}`
  return groupConsecutive(applicablePolicies(policies, caller), tieOf).flatMap((group) =>
    resolveTiedMembers(
      group.map((policy) =>
        specificityOrdered(flattenPolicyRules([{ rules: deliveredRuleIds(policy.id ?? "", policy.rules) }])),
      ),
    ),
  )
}

function directToolRules(
  toolPermissions: readonly ScopedToolPermissionRow[],
  roleIds: readonly string[],
): ScopedRule[] {
  const rows = applicableToolPermissionRows(toolPermissions, roleIds)
  return groupConsecutive(rows, (row) => String(row.priority ?? 0)).flatMap((group) =>
    resolveTiedMembers(
      group.map((row): DirectToolRule[] => [
        { ruleId: toolPermissionRuleId(row), permission: row.toolId, pattern: row.pattern ?? "*", action: row.action },
      ]),
    ),
  )
}

function identified(rule: ScopedRule, index: number): IdentifiedRule {
  return rule.ruleId === undefined
    ? { ...rule, ruleId: derivedRuleId("unidentified", String(index), ruleContentKey(rule)) }
    : { ...rule, ruleId: rule.ruleId }
}

export function callerToolRules(
  toolPermissions: readonly ScopedToolPermissionRow[],
  policies: readonly ScopedPolicyRow[],
  caller: PolicyCaller,
): IdentifiedRule[] {
  return distinctRuleIds(
    [...directToolRules(toolPermissions, caller.roleIds), ...tiedPolicyRules(policies, caller)].map(identified),
  )
}
