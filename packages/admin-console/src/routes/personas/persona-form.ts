import type { PolicyRule } from "#lib/permission-rules.ts"

export interface ModelEntry {
  providerId: string
  modelId: string
}

export interface RoutingCondition {
  type: string
  operator: string
  value: string | number
}

export interface RoutingRuleEntry {
  conditions: RoutingCondition[]
  model: string
  priority: number
  label: string
}

export interface PersonaForm {
  name: string
  description: string
  specialty: string
  mode: string
  prompt: string
  color: string
  hidden: boolean
  modelStrategy: string
  model: string
  routingRules: RoutingRuleEntry[]
  permissionRules: PolicyRule[]
  enabled: boolean
}

export interface StoredRoutingRule {
  conditions: RoutingCondition[]
  model: ModelEntry
  priority: number
  label?: string | null
}

export function modelKey(model: ModelEntry | null | undefined): string {
  return model ? `${model.providerId}/${model.modelId}` : ""
}

export function modelRef(key: string): ModelEntry | null {
  const slash = key.indexOf("/")
  if (slash <= 0 || slash === key.length - 1) return null
  return { providerId: key.slice(0, slash), modelId: key.slice(slash + 1) }
}

export const emptyRule = (): RoutingRuleEntry => ({
  conditions: [{ type: "complexity_score", operator: "lte", value: 3 }],
  model: "",
  priority: 0,
  label: "",
})

const PERSONA_COLOR = /^#[0-9a-fA-F]{6}$/

export function isPersonaColor(value: string): boolean {
  return PERSONA_COLOR.test(value)
}

export function personaColorPayload(value: string, editing: boolean): string | null | undefined {
  const trimmed = value.trim()
  if (isPersonaColor(trimmed)) return trimmed
  if (trimmed === "" && editing) return null
  return undefined
}
