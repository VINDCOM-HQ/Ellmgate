import z from "zod"
import { Policy } from "./policy"
import { PolicyCapabilities } from "./policy-capabilities"
import { PolicyControlContract } from "./policy-control-contract"
import { PolicyHierarchy } from "./policy-hierarchy"
import { PolicyRuleId } from "./policy-rule-id"
import { PolicyToolDefaults } from "./policy-tool-defaults"
import { PolicyUrlRule } from "./policy-url-rule"

export namespace PolicySurface {
  export const GATEWAY_TOOL_KINDS = PolicyToolDefaults.KINDS
  export const TOOL_KINDS = [...GATEWAY_TOOL_KINDS, "engine_tool"] as const
  export const ToolKind = z.enum(TOOL_KINDS)
  export type ToolKind = z.infer<typeof ToolKind>

  export const Tool = z.strictObject({
    name: z.string().min(1),
    kind: ToolKind,
    effect: PolicyToolDefaults.Effect.optional(),
  })
  export type Tool = z.infer<typeof Tool>

  export const Rule = z.strictObject({
    ruleId: PolicyRuleId.Schema.optional(),
    permission: z.string().min(1),
    pattern: z.string(),
    action: Policy.Action,
    position: z.number().int().nonnegative(),
    onBlock: PolicyControlContract.OnBlock.optional(),
  })
  export type Rule = z.infer<typeof Rule>

  export const Input = z.strictObject({
    surface: PolicyControlContract.SurfaceId,
    tool: Tool,
    target: z.string(),
    controls: z.array(PolicyControlContract.StoredControl),
    rules: z.array(Rule),
  })
  export type Input = z.input<typeof Input>

  export const SOURCES = ["control", "custom_rule", "default", "surface"] as const

  export const Decision = z.strictObject({
    action: PolicyHierarchy.Action,
    allowForSession: z.boolean(),
    source: z.enum(SOURCES),
    refusalClass: z.string().min(1).optional(),
    ruleId: PolicyRuleId.Schema.optional(),
    position: z.number().int().nonnegative().optional(),
    onBlock: PolicyControlContract.OnBlock.optional(),
  })
  export type Decision = z.infer<typeof Decision>

  type ControlVerdict = {
    readonly action: "deny" | "ask_every_time"
    readonly refusalClass: string
    readonly onBlock?: PolicyControlContract.OnBlock
  }

  const STAR = "*"
  const ANY_ONE = "?"
  const OPTIONAL_ARGUMENTS_SUFFIX = " *"
  const NETWORK_OUTBOUND = "network_outbound"
  const READ_ONLY_CLASS = "read_only"
  const TOOL_CLASS = "tool"
  const WEB_KINDS: readonly ToolKind[] = ["web_search", "web_fetch"]
  const EXTERNAL_KINDS: readonly ToolKind[] = ["mcp", "plugin"]

  export function globMatches(value: string, glob: string): boolean {
    const text = [...value]
    const pattern = [...glob]
    let position = 0
    let cursor = 0
    let star = -1
    let consumed = 0
    while (position < text.length) {
      const symbol = pattern.at(cursor)
      if (symbol === STAR) {
        star = cursor
        consumed = position
        cursor += 1
      } else if (symbol !== undefined && (symbol === ANY_ONE || symbol === text.at(position))) {
        position += 1
        cursor += 1
      } else if (star >= 0) {
        cursor = star + 1
        consumed += 1
        position = consumed
      } else {
        return false
      }
    }
    return pattern.slice(cursor).every((symbol) => symbol === STAR)
  }

  function normalised(text: string): string {
    return text.replaceAll("\\", "/")
  }

  function patternVariants(pattern: string): string[] {
    const normal = normalised(pattern)
    return normal.endsWith(OPTIONAL_ARGUMENTS_SUFFIX)
      ? [normal, normal.slice(0, -OPTIONAL_ARGUMENTS_SUFFIX.length)]
      : [normal]
  }

  export function textPatternMatches(text: string, pattern: string): boolean {
    const target = normalised(text)
    return patternVariants(pattern).some((variant) => globMatches(target, variant))
  }

  export function coversEverything(pattern: string): boolean {
    return patternVariants(pattern).some((variant) => variant.length > 0 && [...variant].every((symbol) => symbol === STAR))
  }

  function effectsOf(tool: Tool): readonly string[] {
    return tool.kind === "web_fetch" ? [NETWORK_OUTBOUND] : []
  }

  function listedReadOnly(tool: Tool, controls: readonly PolicyControlContract.StoredControl[]): boolean {
    return controls.some((control) => {
      const listed = control.params.readOnlyTools
      return Array.isArray(listed) && listed.includes(tool.name)
    })
  }

  function controlRefusal(definition: PolicyCapabilities.Control, tool: Tool, params: Record<string, unknown>): string | undefined {
    const listed = definition.tools.includes(tool.name)
    if (definition.kind === "tool_off") return listed ? "no_shell" : undefined
    if (definition.kind === "allow_list") {
      if (!EXTERNAL_KINDS.includes(tool.kind)) return undefined
      const marked = Array.isArray(params.readOnlyTools) && params.readOnlyTools.includes(tool.name)
      return marked ? undefined : READ_ONLY_CLASS
    }
    if (definition.kind === "capability_deny" || definition.kind === "capability_ask") {
      const hit = effectsOf(tool).find((capability) => definition.capabilities.includes(capability))
      return hit ?? (listed ? NETWORK_OUTBOUND : undefined)
    }
    return undefined
  }

  function controlVerdicts(tool: Tool, controls: readonly PolicyControlContract.StoredControl[]): ControlVerdict[] {
    return controls.flatMap((stored) => {
      if (!PolicyCapabilities.isControl(stored.id)) return []
      return PolicyCapabilities.expandControl(stored.id).flatMap((definition): ControlVerdict[] => {
        const refusalClass = controlRefusal(definition, tool, stored.params)
        if (refusalClass === undefined) return []
        const action = definition.action === "ask" ? "ask_every_time" : "deny"
        return [{ action, refusalClass, ...(stored.onBlock ? { onBlock: stored.onBlock } : {}) }]
      })
    })
  }

  function strictestControl(verdicts: readonly ControlVerdict[]): ControlVerdict | undefined {
    return verdicts.find((verdict) => verdict.action === "deny") ?? verdicts[0]
  }

  function capabilityRuleMatches(capability: string, tool: Tool, rule: Rule, target: string): boolean {
    if (!PolicyCapabilities.GATEWAY_CAPABILITIES.includes(capability)) return false
    if (tool.kind === "web_fetch") return PolicyUrlRule.matches(target, rule.pattern, rule.action)
    if (tool.kind === "web_search") return coversEverything(rule.pattern)
    return false
  }

  export function ruleMatches(rule: Rule, tool: Tool, target: string): boolean {
    const capability = PolicyCapabilities.capabilityOf(rule.permission)
    if (capability !== undefined) return capabilityRuleMatches(capability.id, tool, rule, target)
    if (!globMatches(tool.name, rule.permission)) return false
    if (EXTERNAL_KINDS.includes(tool.kind) && coversEverything(rule.pattern)) return true
    if (tool.kind === "web_fetch") return PolicyUrlRule.matches(target, rule.pattern, rule.action)
    return textPatternMatches(target, rule.pattern)
  }

  export function decidingRule(rules: readonly Rule[], tool: Tool, target: string): Rule | undefined {
    return rules
      .filter((rule) => ruleMatches(rule, tool, target))
      .reduce<Rule | undefined>((top, rule) => (top === undefined || rule.position >= top.position ? rule : top), undefined)
  }

  export function refusalClassOfRule(rule: Pick<Rule, "permission">, tool: Tool): string {
    const capability = PolicyCapabilities.capabilityOf(rule.permission)
    if (capability !== undefined) return capability.id
    return WEB_KINDS.includes(tool.kind) ? NETWORK_OUTBOUND : TOOL_CLASS
  }

  export function effectOf(tool: Tool, controls: readonly PolicyControlContract.StoredControl[]): PolicyToolDefaults.Effect {
    if (EXTERNAL_KINDS.includes(tool.kind) && listedReadOnly(tool, controls)) return "read"
    return tool.effect ?? "unknown"
  }

  function strictestOnBlock(
    choices: readonly (PolicyControlContract.OnBlock | undefined)[],
  ): PolicyControlContract.OnBlock | undefined {
    if (choices.includes("end_turn")) return "end_turn"
    return choices.includes("continue") ? "continue" : undefined
  }

  export function decide(raw: Input): Decision {
    const input = Input.parse(raw)
    const { tool } = input
    if (tool.kind === "engine_tool") return { action: "deny", allowForSession: false, source: "surface" }
    const verdicts = controlVerdicts(tool, input.controls)
    const control = strictestControl(verdicts)
    const rule = decidingRule(input.rules, tool, input.target)
    const fallback = PolicyToolDefaults.defaultAction(tool.kind, effectOf(tool, input.controls)) ?? "ask_every_time"
    const outcome = PolicyHierarchy.resolve({
      contract: "supported",
      controls: control?.action ?? null,
      custom: rule ? { action: rule.action } : null,
      fallback: { action: fallback, source: "default" },
    })
    const source = z.enum(SOURCES).parse(outcome.source)
    const fromRule = source === "custom_rule" && rule !== undefined
    const denied = outcome.action === "deny"
    const refusalClass = !denied
      ? undefined
      : source === "control"
        ? control?.refusalClass
        : fromRule
          ? refusalClassOfRule(rule, tool)
          : TOOL_CLASS
    const onBlock = denied
      ? strictestOnBlock([
          ...verdicts.filter((verdict) => verdict.action === "deny").map((verdict) => verdict.onBlock),
          rule !== undefined && Policy.normalised(rule.action) === "deny" ? rule.onBlock : undefined,
        ])
      : undefined
    return {
      action: outcome.action,
      allowForSession: outcome.allowForSession,
      source,
      ...(refusalClass !== undefined ? { refusalClass } : {}),
      ...(fromRule && rule.ruleId !== undefined ? { ruleId: rule.ruleId } : {}),
      ...(fromRule ? { position: rule.position } : {}),
      ...(onBlock !== undefined ? { onBlock } : {}),
    }
  }
}
