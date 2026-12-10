import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicyRuleId } from "@vindcom/platform-core/schemas/policy-rule-id"
import { PolicySurface } from "@vindcom/platform-core/schemas/policy-surface"
import { PolicyToolDefaults } from "@vindcom/platform-core/schemas/policy-tool-defaults"
import type { PolicyCaller } from "#lib/policy-targeting.ts"
import { applicablePolicies, type DecidingLayer, type EffectivePolicy } from "./effective"
import { resolveCallerControls, storedControls, type ManagedControl } from "./resolve"

export type GatewayAction = PolicyToolDefaults.Action

export type GatewayRow = {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly action: GatewayAction
  readonly allowForSession: boolean
  readonly layer: DecidingLayer
}

type GatewayToolRow = {
  readonly id: string
  readonly label: string
  readonly tool: PolicySurface.Tool
}

export const GATEWAY_TOOL_ROWS: readonly GatewayToolRow[] = [
  { id: "web_search", label: "Web search", tool: { name: "websearch", kind: "web_search" } },
  { id: "web_fetch", label: "Web fetch", tool: { name: "webfetch", kind: "web_fetch" } },
  { id: "task", label: "Task helper", tool: { name: "task", kind: "task" } },
  { id: "mcp_read", label: "MCP tool, read-only", tool: { name: "mcp_tool", kind: "mcp", effect: "read" } },
  {
    id: "mcp_unknown",
    label: "MCP tool that may change something",
    tool: { name: "mcp_tool", kind: "mcp", effect: "unknown" },
  },
  { id: "mcp_change", label: "MCP tool, destructive", tool: { name: "mcp_tool", kind: "mcp", effect: "change" } },
  { id: "plugin", label: "Plugin tool", tool: { name: "plugin_tool", kind: "plugin", effect: "unknown" } },
]

export const GATEWAY_ACTION_LABELS: Readonly<Record<GatewayAction, string>> = {
  allow: "Allow",
  ask: "Ask",
  ask_every_time: "Ask every time",
  deny: "Deny",
}

export const GATEWAY_ACTION_BADGES: Readonly<Record<GatewayAction, string>> = {
  allow: "badge-green",
  ask: "badge-amber",
  ask_every_time: "badge-amber",
  deny: "badge-red",
}

const GATEWAY: PolicyCapabilities.SurfaceId = "gateway"
const NETWORK_PERMISSION = `${PolicyCapabilities.PERMISSION_PREFIX}network_outbound`
const EVERY_TOOL = "*"
const NETWORK_INTENT = "network"
const ANY_CALL = ""
const EXTERNAL_KINDS: readonly PolicySurface.ToolKind[] = ["mcp", "plugin"]

type StoredRule = {
  readonly ruleId?: unknown
  readonly permission?: unknown
  readonly pattern?: unknown
  readonly intent?: unknown
  readonly urlPattern?: unknown
  readonly action?: unknown
}

type PlacedRule = { readonly rule: PolicySurface.Rule; readonly policy: string }

function storedRules(raw: unknown): StoredRule[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (entry): entry is StoredRule => typeof entry === "object" && entry !== null && !Array.isArray(entry),
  )
}

function hasIntent(rule: StoredRule): boolean {
  return typeof rule.intent === "string" && rule.intent.length > 0
}

function surfaceRule(rule: StoredRule, position: number): PolicySurface.Rule | null {
  const permission = typeof rule.permission === "string" ? rule.permission : ""
  const pattern = typeof rule.pattern === "string" ? rule.pattern : EVERY_TOOL
  const ruleId = PolicyRuleId.of(rule)
  const identity = ruleId === undefined ? {} : { ruleId }
  const candidate = hasIntent(rule)
    ? rule.intent === NETWORK_INTENT && permission === EVERY_TOOL
      ? { permission: NETWORK_PERMISSION, pattern: typeof rule.urlPattern === "string" ? rule.urlPattern : pattern }
      : null
    : PolicyCapabilities.appliesOn(PolicyCapabilities.ruleSurfaces({ permission }), GATEWAY)
      ? { permission, pattern }
      : null
  if (candidate === null) return null
  const parsed = PolicySurface.Rule.safeParse({ ...identity, ...candidate, action: rule.action, position })
  return parsed.success ? parsed.data : null
}

function deliveredRules(applicable: readonly EffectivePolicy[]): PlacedRule[] {
  return applicable
    .flatMap((policy) => storedRules(policy.rules).map((rule) => ({ rule, policy: policy.name })))
    .flatMap(({ rule, policy }, position) => {
      const placed = surfaceRule(rule, position)
      return placed === null ? [] : [{ rule: placed, policy }]
    })
}

function rulesFor(tool: PolicySurface.Tool, rules: readonly PolicySurface.Rule[]): PolicySurface.Rule[] {
  if (!EXTERNAL_KINDS.includes(tool.kind)) return [...rules]
  return rules.filter((rule) => PolicySurface.coversEverything(rule.permission))
}

function gatewayControls(applicable: readonly EffectivePolicy[], caller: PolicyCaller): ManagedControl[] {
  return resolveCallerControls(applicable, caller, PolicyBlock.DEFAULTS).filter(
    (control) =>
      PolicyCapabilities.isControl(control.id) &&
      PolicyCapabilities.appliesOn(PolicyCapabilities.controlSurfaces(control.id), GATEWAY),
  )
}

function decide(tool: PolicySurface.Tool, controls: readonly ManagedControl[], rules: readonly PolicySurface.Rule[]) {
  return PolicySurface.decide({ surface: GATEWAY, tool, target: ANY_CALL, controls: [...controls], rules: [...rules] })
}

function controlLayer(
  tool: PolicySurface.Tool,
  action: GatewayAction,
  controls: readonly ManagedControl[],
  applicable: readonly EffectivePolicy[],
): DecidingLayer {
  const deciding = controls.find((control) => {
    const alone = decide(tool, [control], [])
    return alone.source === "control" && alone.action === action
  })
  if (deciding === undefined) return { kind: "default" }
  const holder = applicable.find((policy) =>
    storedControls(policy.controls).some((stored) => stored.id === deciding.id),
  )
  const label = PolicyCapabilities.controlOf(deciding.id)?.label ?? deciding.id
  return { kind: "control", control: label, policy: holder?.name ?? "" }
}

function ruleLayer(position: number | undefined, placed: readonly PlacedRule[]): DecidingLayer {
  const entry = placed.find((candidate) => candidate.rule.position === position)
  if (entry === undefined) return { kind: "default" }
  const identity = entry.rule.ruleId === undefined ? {} : { ruleId: entry.rule.ruleId }
  return { kind: "rule", policy: entry.policy, ...identity }
}

function description(tool: PolicySurface.Tool): string {
  if (tool.kind === "engine_tool") return ""
  return PolicyToolDefaults.entryFor(tool.kind, tool.effect ?? "unknown")?.note ?? ""
}

export function gatewayEffectiveResult(policies: readonly EffectivePolicy[], caller: PolicyCaller): GatewayRow[] {
  const applicable = applicablePolicies(policies, caller)
  const controls = gatewayControls(applicable, caller)
  const placed = deliveredRules(applicable)
  const rules = placed.map((entry) => entry.rule)
  return GATEWAY_TOOL_ROWS.map((row) => {
    const decision = decide(row.tool, controls, rulesFor(row.tool, rules))
    const layer =
      decision.source === "control"
        ? controlLayer(row.tool, decision.action, controls, applicable)
        : decision.source === "custom_rule"
          ? ruleLayer(decision.position, placed)
          : ({ kind: "default" } as const)
    return {
      id: row.id,
      label: row.label,
      description: description(row.tool),
      action: decision.action,
      allowForSession: decision.allowForSession,
      layer,
    }
  })
}
