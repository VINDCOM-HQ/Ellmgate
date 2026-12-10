import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import type { PolicyCaller } from "#lib/policy-targeting.ts"
import { appliesTo, storedControls, type ControlledPolicy, type StoredControl } from "./resolve"

export type Verdict = "allow" | "conditional" | "ask" | "deny"

export type DecidingLayer =
  | { readonly kind: "control"; readonly control: string; readonly policy: string }
  | { readonly kind: "rule"; readonly policy: string; readonly ruleId?: string }
  | { readonly kind: "default" }

export type EffectiveSection = "capabilities" | "programs" | "tools"

export type EffectiveRow = {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly section: EffectiveSection
  readonly verdict: Verdict
  readonly layer: DecidingLayer
}

export type EffectivePolicy = ControlledPolicy & {
  readonly name: string
  readonly priority: number | null
  readonly rules: unknown
}

type Target =
  | { readonly kind: "capability"; readonly id: string }
  | { readonly kind: "class"; readonly id: string }
  | { readonly kind: "tool"; readonly id: string; readonly tools: readonly string[] }
  | { readonly kind: "path"; readonly pathPattern: string }

type Control = PolicyCapabilities.Control

type Placed = { readonly stored: StoredControl; readonly top: Control; readonly member: Control; readonly policy: string }

const SEVERITY: Readonly<Record<Verdict, number>> = { allow: 0, conditional: 1, ask: 2, deny: 3 }

export function stricter(first: Verdict, second: Verdict): boolean {
  return SEVERITY[first] > SEVERITY[second]
}

export const TOOL_ROWS: readonly { id: string; label: string; description: string; tools: readonly string[] }[] = [
  { id: "shell", label: "Run commands", description: "The shell tool", tools: ["bash"] },
  { id: "file_tools", label: "File edit tools", description: "write, edit, apply_patch, office_write", tools: ["write", "edit", "apply_patch", "office_write"] },
  { id: "web", label: "Web search and fetch", description: "The websearch and webfetch tools", tools: ["websearch", "webfetch"] },
]

function placedControls(policy: { readonly controls?: unknown }, name: string): Placed[] {
  return storedControls(policy.controls).flatMap((stored) => {
    const top = PolicyCapabilities.controlOf(stored.id)
    if (!top) return []
    return PolicyCapabilities.expandControl(stored.id).map((member) => ({ stored, top, member, policy: name }))
  })
}

function classVerdict(member: Control, id: string): Verdict | null {
  const closure = PolicyCapabilities.CLOSURE
  const listed = member.classes.includes(id)
  if (member.kind === "tool_off") return member.tools.includes("bash") ? "deny" : null
  if (member.kind === "allow_list") return listed ? "deny" : null
  if (member.kind === "capability_ask") return listed || closure.denied.includes(id) ? "ask" : null
  if (member.kind !== "capability_deny") return null
  if (listed || closure.denied.includes(id)) return "deny"
  return closure.conditional.some((entry) => entry.class === id) ? "conditional" : null
}

function capabilityVerdict(member: Control, id: string): Verdict | null {
  if (!member.capabilities.includes(id)) return null
  if (member.kind === "allow_list" || member.kind === "capability_deny") return "deny"
  return member.kind === "capability_ask" ? "ask" : null
}

function toolVerdict(member: Control, tools: readonly string[]): Verdict | null {
  if (tools.some((tool) => member.tools.includes(tool))) return member.action === "ask" ? "ask" : "deny"
  const writesFiles = tools.includes("write") && member.capabilities.includes("file_write")
  return writesFiles && member.kind === "capability_ask" ? "ask" : null
}

function groupsOf(stored: StoredControl): readonly string[] {
  const groups = stored.params.groups
  return Array.isArray(groups) ? groups.filter((group): group is string => typeof group === "string") : []
}

function pathVerdict(entry: Placed, pathPattern: string): Verdict | null {
  if (entry.member.kind !== "path_deny") return null
  const chosen = PolicyCapabilities.SENSITIVE_FILES.filter((file) => groupsOf(entry.stored).includes(file.id))
  return chosen.some((file) => file.pathPattern === pathPattern) ? "deny" : null
}

function verdictFor(entry: Placed, target: Target): Verdict | null {
  switch (target.kind) {
    case "capability":
      return capabilityVerdict(entry.member, target.id)
    case "class":
      return classVerdict(entry.member, target.id)
    case "tool":
      return toolVerdict(entry.member, target.tools)
    case "path":
      return pathVerdict(entry, target.pathPattern)
  }
}

export type ControlDecision = { readonly verdict: Verdict; readonly control: Control; readonly policy: string }

function strictestControl(placed: readonly Placed[], target: Target): ControlDecision | null {
  return placed.reduce<ControlDecision | null>((best, entry) => {
    const verdict = verdictFor(entry, target)
    if (verdict === null || (best !== null && !stricter(verdict, best.verdict))) return best
    return { verdict, control: entry.top, policy: entry.policy }
  }, null)
}

type StoredRule = {
  readonly ruleId?: unknown
  readonly permission?: unknown
  readonly pattern?: unknown
  readonly intent?: unknown
  readonly pathPattern?: unknown
  readonly action?: unknown
}

function verdictOfAction(action: unknown): Verdict | null {
  if (action === "allow") return "allow"
  if (action === "deny") return "deny"
  return action === "ask" || action === "ask_allow_session" ? "ask" : null
}

const INTENT_CAPABILITY: Readonly<Record<string, string>> = {
  delete: "file_delete",
  write: "file_write",
  network: "network_outbound",
}

export function ruleTarget(rule: StoredRule): Target | null {
  const permission = typeof rule.permission === "string" ? rule.permission : ""
  if (typeof rule.intent === "string") {
    if ((rule.intent === "write" || rule.intent === "delete") && typeof rule.pathPattern === "string") {
      const sensitive = PolicyCapabilities.SENSITIVE_FILES.some((file) => file.pathPattern === rule.pathPattern)
      if (sensitive) return { kind: "path", pathPattern: rule.pathPattern }
    }
    const capability = INTENT_CAPABILITY[rule.intent]
    return capability && rule.pathPattern === undefined ? { kind: "capability", id: capability } : null
  }
  const capability = PolicyCapabilities.capabilityOf(permission)
  if (capability) return { kind: "capability", id: capability.id }
  const tool = TOOL_ROWS.find((row) => row.tools.includes(permission))
  return tool ? { kind: "tool", id: tool.id, tools: [permission] } : null
}

function ruleMatches(rule: StoredRule, target: Target): boolean {
  if (rule.intent !== undefined || (rule.pattern !== undefined && rule.pattern !== "*")) return false
  if (rule.permission === "*") return target.kind !== "class"
  if (target.kind === "capability") return PolicyCapabilities.capabilityOf(String(rule.permission))?.id === target.id
  return target.kind === "tool" && target.tools.includes(String(rule.permission))
}

type RuleDecision = { readonly verdict: Verdict; readonly policy: string; readonly ruleId?: string }

function ruleDecision(verdict: Verdict, policy: string, rule: StoredRule): RuleDecision {
  const ruleId = PolicyRuleId.of(rule)
  return ruleId === undefined ? { verdict, policy } : { verdict, policy, ruleId }
}

function lastRule(policies: readonly EffectivePolicy[], target: Target): RuleDecision | null {
  return policies.reduce<RuleDecision | null>((found, policy) => {
    const rules = Array.isArray(policy.rules) ? (policy.rules as StoredRule[]) : []
    return rules.reduce((current, rule) => {
      const verdict = verdictOfAction(rule.action)
      return verdict !== null && ruleMatches(rule, target) ? ruleDecision(verdict, policy.name, rule) : current
    }, found)
  }, null)
}

function decide(
  placed: readonly Placed[],
  policies: readonly EffectivePolicy[],
  target: Target,
): { verdict: Verdict; layer: DecidingLayer } {
  const control = strictestControl(placed, target)
  const rule = target.kind === "class" ? null : lastRule(policies, target)
  if (control && (!rule || !stricter(rule.verdict, control.verdict))) {
    return { verdict: control.verdict, layer: { kind: "control", control: control.control.label, policy: control.policy } }
  }
  if (rule) {
    const identity = rule.ruleId === undefined ? {} : { ruleId: rule.ruleId }
    return { verdict: rule.verdict, layer: { kind: "rule", policy: rule.policy, ...identity } }
  }
  return { verdict: "allow", layer: { kind: "default" } }
}

function rowTargets(): readonly (Omit<EffectiveRow, "verdict" | "layer"> & { readonly target: Target })[] {
  return [
    ...PolicyCapabilities.CAPABILITIES.map((capability) => ({
      id: capability.id,
      label: capability.label,
      description: capability.description,
      section: "capabilities" as const,
      target: { kind: "capability" as const, id: capability.id },
    })),
    ...PolicyCapabilities.EXECUTION_CLASSES.map((executionClass) => ({
      id: executionClass.id,
      label: executionClass.label,
      description: executionClass.description,
      section: "programs" as const,
      target: { kind: "class" as const, id: executionClass.id },
    })),
    ...TOOL_ROWS.map((row) => ({
      id: row.id,
      label: row.label,
      description: row.description,
      section: "tools" as const,
      target: { kind: "tool" as const, id: row.id, tools: row.tools },
    })),
  ]
}

export function applicablePolicies<T extends EffectivePolicy>(policies: readonly T[], caller: PolicyCaller): T[] {
  return policies
    .filter((policy) => appliesTo(policy, caller))
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
}

export function effectiveResult(policies: readonly EffectivePolicy[], caller: PolicyCaller): EffectiveRow[] {
  const applicable = applicablePolicies(policies, caller)
  const placed = applicable.flatMap((policy) => placedControls(policy, policy.name))
  return rowTargets().map(({ target, ...row }) => ({ ...row, ...decide(placed, applicable, target) }))
}

export function ruleOverride(rule: StoredRule, policy: { readonly controls?: unknown }): string | null {
  const target = ruleTarget(rule)
  const ruleVerdict = verdictOfAction(rule.action)
  if (target === null || ruleVerdict === null) return null
  const decision = strictestControl(placedControls(policy, ""), target)
  return decision && stricter(decision.verdict, ruleVerdict) ? decision.control.label : null
}
