import { and, eq } from "drizzle-orm"
import { filterSelectableAgentPersonas } from "@vindcom/platform-core/agent-persona/selectable-personas"
import type { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import { RoutingRule } from "@vindcom/platform-core/schemas/routing-rule"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { getConsoleAssistantExcludeNames } from "#lib/server/assistant-persona.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export const GATEWAY_PERSONA_COLUMNS = {
  id: agentPersonaTable.id,
  name: agentPersonaTable.name,
  description: agentPersonaTable.description,
  mode: agentPersonaTable.mode,
  color: agentPersonaTable.color,
  prompt: agentPersonaTable.prompt,
  enabled: agentPersonaTable.enabled,
  hidden: agentPersonaTable.hidden,
  model: agentPersonaTable.model,
  modelStrategy: agentPersonaTable.modelStrategy,
  routingRules: agentPersonaTable.routingRules,
  permission: agentPersonaTable.permission,
}

export type GatewayPersonaRow = {
  readonly id: string
  readonly name: string
  readonly description: string | null
  readonly mode: string
  readonly color: string | null
  readonly prompt: string
  readonly enabled: boolean
  readonly hidden: boolean | null
  readonly model: { providerId: string; modelId: string } | null
  readonly modelStrategy: string
  readonly routingRules: readonly unknown[]
  readonly permission: Record<string, string | Record<string, string>> | null
}

function readableRules(rules: readonly unknown[] | null | undefined): RoutingRule.Info[] {
  return (rules ?? []).flatMap((rule) => {
    const parsed = RoutingRule.Info.safeParse(rule)
    return parsed.success ? [parsed.data] : []
  })
}

export function toGatewayPersona(row: GatewayPersonaRow): GatewayCatalogueApi.Persona {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    mode: row.mode ?? null,
    color: row.color ?? null,
    systemPrompt: row.prompt,
    enabled: row.enabled,
    hidden: row.hidden ?? false,
    model: row.model ?? null,
    modelStrategy: AgentPersona.ModelStrategy.parse(row.modelStrategy ?? undefined),
    routingRules: readableRules(row.routingRules),
    permission: row.permission ?? {},
  }
}

function withoutNames(rows: readonly GatewayPersonaRow[], names: ReadonlySet<string>): GatewayPersonaRow[] {
  return rows.filter((row) => !names.has(row.name))
}

export async function listGatewayPersonas(
  tenantId: string,
  query: GatewayCatalogueApi.PersonasQuery,
): Promise<GatewayCatalogueApi.Persona[]> {
  const scope = query.name
    ? and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, query.name))
    : eq(agentPersonaTable.tenantId, tenantId)
  const [assistantNames, rows, paused] = await Promise.all([
    getConsoleAssistantExcludeNames(tenantId),
    db().select(GATEWAY_PERSONA_COLUMNS).from(agentPersonaTable).where(scope),
    EditionLimitState.pausedPersonaIds(tenantId),
  ])
  const effective = EditionLimitState.withEffectiveEnabled(rows, paused)
  const visible = withoutNames(effective, assistantNames).sort((a, b) => a.name.localeCompare(b.name))
  const listed = query.selectable
    ? filterSelectableAgentPersonas(visible.map((row) => ({ ...row, hidden: row.hidden ?? false })))
    : visible
  return listed.map(toGatewayPersona)
}
