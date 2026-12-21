import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"

type Body = ManagedConfigV2.Body
type PolicyRule = ManagedConfigV2.PolicyRule
type Persona = ManagedConfigV2.Persona
type Command = Body["commands"][number]
type McpServer = Body["mcpServers"][number]
type ApprovedModel = Body["approvedModels"][number]
type RoutingRule = Persona["routingRules"][number]

export type PersonaRow = {
  readonly name: string
  readonly description: string | null
  readonly specialty: string | null
  readonly mode: string
  readonly prompt: string
  readonly color: string | null
  readonly hidden: boolean | null
  readonly modelStrategy: string | null
  readonly model: unknown
  readonly routingRules: unknown
  readonly permission: unknown
  readonly harness: unknown
}

export type CommandRow = {
  readonly name: string
  readonly template: string
  readonly description: string | null
  readonly agent: string | null
  readonly model: string | null
  readonly subtask: boolean | null
}

export type McpServerEntry = { readonly id: string; readonly name: string; readonly url?: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const filled = (value: string | null | undefined): string | undefined =>
  value !== null && value !== undefined && value.trim().length > 0 ? value : undefined

export function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return items.filter((item, index) => items.findIndex((other) => key(other) === key(item)) === index)
}

export function policyRule(raw: unknown): PolicyRule | undefined {
  if (!isRecord(raw)) return undefined
  const parsed = ManagedConfigV2.PolicyRule.safeParse({
    ruleId: raw.ruleId ?? undefined,
    permission: raw.permission,
    pattern: typeof raw.pattern === "string" ? raw.pattern : "*",
    intent: raw.intent ?? undefined,
    pathPattern: raw.pathPattern ?? undefined,
    recursive: raw.recursive ?? undefined,
    force: raw.force ?? undefined,
    urlPattern: raw.urlPattern ?? undefined,
    envPattern: raw.envPattern ?? undefined,
    action: raw.action,
    onBlock: raw.onBlock ?? undefined,
  })
  if (!parsed.success) return undefined
  return filled(parsed.data.permission) && filled(parsed.data.pattern) ? parsed.data : undefined
}

export function policyRules(raws: readonly unknown[]): PolicyRule[] {
  return raws.flatMap((raw) => {
    const rule = policyRule(raw)
    return rule ? [rule] : []
  })
}

export function toolPermissionRules(raws: readonly unknown[]): ManagedConfigV2.ToolPermissionRule[] {
  return policyRules(raws).flatMap((rule) => (rule.ruleId === undefined ? [] : [{ ...rule, ruleId: rule.ruleId }]))
}

export function personaPermissionRules(permission: unknown): PolicyRule[] {
  if (!isRecord(permission)) return []
  return policyRules(
    Object.entries(permission).flatMap(([name, setting]) =>
      isRecord(setting)
        ? Object.entries(setting).map(([pattern, action]) => ({ permission: name, pattern, action }))
        : [{ permission: name, pattern: "*", action: setting }],
    ),
  )
}

const ROLE_BY_MODE: Readonly<Record<string, ManagedConfigV2.AgentRole>> = {
  primary: "primary",
  subagent: "subagent",
  all: "any",
}

function routingRules(raw: unknown): RoutingRule[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    const parsed = ManagedConfigV2.RoutingRule.safeParse(entry)
    return parsed.success && parsed.data.conditions.length > 0 ? [parsed.data] : []
  })
}

function modelRef(raw: unknown): ManagedConfigV2.ModelRef | undefined {
  const parsed = ManagedConfigV2.ModelRef.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

function strategyOf(row: PersonaRow, rules: readonly RoutingRule[]): Persona["modelStrategy"] {
  const strategy = ManagedConfigV2.Persona.shape.modelStrategy.safeParse(row.modelStrategy ?? "inherit")
  if (!strategy.success) return "inherit"
  if (strategy.data === "fixed" && !modelRef(row.model)) return "inherit"
  if (strategy.data === "routed" && rules.length === 0) return "inherit"
  return strategy.data
}

const STRATEGIES_WITH_MODEL: ReadonlySet<Persona["modelStrategy"]> = new Set(["fixed", "routed"])

function harnessOf(row: PersonaRow): AgentHarness.Definition | undefined {
  if (row.harness === null || row.harness === undefined || EngineBuiltInAgents.isEngineBuiltIn(row.name)) {
    return undefined
  }
  const parsed = AgentHarness.Definition.safeParse(row.harness)
  if (!parsed.success || AgentHarness.mismatchedDigests(parsed.data).length > 0) return undefined
  return parsed.data
}

export function persona(row: PersonaRow, apps?: readonly ManagedConfigV2.ClientApp[]): Persona | undefined {
  const role = ROLE_BY_MODE[row.mode]
  if (!role || !filled(row.name) || !filled(row.prompt)) return undefined
  const rules = routingRules(row.routingRules)
  const modelStrategy = strategyOf(row, rules)
  return {
    name: row.name,
    description: filled(row.description),
    specialty: filled(row.specialty),
    role,
    prompt: row.prompt,
    color: filled(row.color),
    hidden: row.hidden ? true : undefined,
    modelStrategy,
    model: STRATEGIES_WITH_MODEL.has(modelStrategy) ? modelRef(row.model) : undefined,
    routingRules: modelStrategy === "routed" ? rules : [],
    permissions: personaPermissionRules(row.permission),
    harness: harnessOf(row),
    apps: apps === undefined ? undefined : [...apps],
  }
}

export function command(row: CommandRow): Command | undefined {
  if (!filled(row.name) || !filled(row.template)) return undefined
  return {
    name: row.name,
    prompt: row.template,
    description: filled(row.description),
    agent: filled(row.agent),
    model: filled(row.model),
    runAsSubagent: row.subtask ?? undefined,
  }
}

export function mcpServer(entry: McpServerEntry): McpServer | undefined {
  if (!filled(entry.id) || !filled(entry.name)) return undefined
  return { id: entry.id, name: entry.name, transport: "http", url: filled(entry.url) }
}

export function approvedModel(model: ApprovedModel): ApprovedModel | undefined {
  if (!filled(model.providerId) || !filled(model.modelId)) return undefined
  const limit = model.limit
  const usable = limit && limit.context > 0 && (limit.input === undefined || limit.input > 0)
  return { ...model, limit: usable ? limit : undefined }
}

const isBuiltIn = (name: string): boolean => (ManagedConfigV2.BuiltInAgents as readonly string[]).includes(name)

export function disabledBuiltIns(names: readonly string[]): string[] {
  return uniqueBy(names.filter(isBuiltIn), (name) => name)
}

export function switchedOffBuiltIns(
  tenantDisabled: readonly string[],
  personas: readonly { readonly name: string; readonly enabled: boolean }[],
): string[] {
  return disabledBuiltIns([...tenantDisabled, ...personas.filter((row) => !row.enabled).map((row) => row.name)])
}

function enabledBuiltIn(name: string, disabled: readonly string[], candidates: readonly string[]): boolean {
  return candidates.includes(name) && !disabled.includes(name)
}

export function canBeDefault(name: string, personas: readonly Persona[], disabled: readonly string[]): boolean {
  return (
    personas.some((entry) => entry.name === name && entry.role !== "subagent") ||
    enabledBuiltIn(name, disabled, ManagedConfigV2.BuiltInPrimaryAgents)
  )
}

export function isKnownAgent(name: string, personas: readonly Persona[], disabled: readonly string[]): boolean {
  return personas.some((entry) => entry.name === name) || enabledBuiltIn(name, disabled, ManagedConfigV2.BuiltInAgents)
}

export function defaultAgents(
  fallback: string | null | undefined,
  perApp: Partial<Record<ManagedConfigV2.ClientApp, string>>,
  personas: readonly Persona[],
  disabled: readonly string[],
): ManagedConfigV2.DefaultAgents {
  const usable = (value: string | null | undefined): string | undefined => {
    const name = filled(value)
    return name && canBeDefault(name, personas, disabled) ? name : undefined
  }
  const entries = [
    ...ManagedConfigV2.ClientApp.options.map((app) => [app, usable(perApp[app])] as const),
    ["fallback", usable(fallback)] as const,
  ].filter((entry): entry is readonly [keyof ManagedConfigV2.DefaultAgents, string] => entry[1] !== undefined)
  return Object.fromEntries(entries)
}

export function commandsForAgents(
  commands: readonly Command[],
  personas: readonly Persona[],
  disabled: readonly string[],
): Command[] {
  return commands.map((entry) =>
    entry.agent === undefined || isKnownAgent(entry.agent, personas, disabled) ? entry : { ...entry, agent: undefined },
  )
}

export function effortPolicy(
  policy: { readonly maxEffort: string; readonly defaultEffort: string; readonly allowAuto: boolean } | undefined,
): ManagedConfigV2.EffortPolicy | undefined {
  if (!policy) return undefined
  const parsed = ManagedConfigV2.EffortPolicy.safeParse(policy)
  if (!parsed.success) return undefined
  const { maxEffort, defaultEffort, allowAuto } = parsed.data
  const order = ManagedConfigV2.EFFORT_LEVELS
  const autoForbidden = defaultEffort === "auto" && !allowAuto
  const aboveMax = defaultEffort !== "auto" && order.indexOf(defaultEffort) > order.indexOf(maxEffort)
  return autoForbidden || aboveMax ? { maxEffort, defaultEffort: maxEffort, allowAuto } : parsed.data
}
