import { eq } from "drizzle-orm"
import {
  filterSubagentPersonas,
  isPrimaryFacingPersonaMode,
} from "@vindcom/platform-core/agent-persona/subagent-personas"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { GATEWAY_AGENT_TOOL_CATALOG, type GatewayAgentToolDefinition } from "./definitions"
import {
  isGatewayToolAllowedByPolicy,
  isGatewayToolPermitted,
  policyRulesForTool,
  type GatewayToolRule,
} from "./permissions"
import { isGatewayToolTenantEnabled } from "./execute"
import { buildTaskToolDefinition } from "./task-tool-definition"
import type { PolicyCaller } from "#lib/server/policy-scope.ts"
import { loadGatewayToolAccess, personaPermissionOf, resolveCallerPersona, type CallerPersona } from "./caller-policy"
import type { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import type { PolicySurface } from "@vindcom/platform-core/schemas/policy-surface"
import { gatewayToolWithheld } from "#lib/server/caller-tool-policy.ts"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export interface GatewayAgentToolsResponse {
  tools: Array<{
    type: "function"
    function: {
      name: string
      description: string
      parameters: Record<string, unknown>
    }
    policyRules: Array<Pick<GatewayToolRule, "ruleId" | "permission" | "pattern" | "action">>
  }>
}

function toWireTool(
  tool: GatewayAgentToolDefinition,
  rules: readonly GatewayToolRule[],
): GatewayAgentToolsResponse["tools"][number] {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
    policyRules: policyRulesForTool(tool.name, rules),
  }
}

const MANAGED_TOOL_KINDS: Readonly<Record<string, PolicySurface.ToolKind>> = {
  websearch: "web_search",
  webfetch: "web_fetch",
  task: "task",
}

function withheldByControls(toolId: string, policy: GatewayCatalogueApi.ToolPolicy | undefined): boolean {
  const kind = MANAGED_TOOL_KINDS[toolId]
  if (policy === undefined || kind === undefined) return false
  return gatewayToolWithheld(policy, { name: toolId, kind })
}

export function gatewayToolOffered(
  toolId: string,
  caller: CallerPersona,
  rules: readonly GatewayToolRule[],
  policy?: GatewayCatalogueApi.ToolPolicy,
): boolean {
  if (caller.kind === "unavailable") return false
  if (withheldByControls(toolId, policy)) return false
  return isGatewayToolPermitted(toolId, personaPermissionOf(caller)) && isGatewayToolAllowedByPolicy(toolId, rules)
}

function delegates(caller: CallerPersona): boolean {
  return caller.kind === "persona" && isPrimaryFacingPersonaMode(caller.mode)
}

async function subagentTaskTool(tenantId: string): Promise<GatewayAgentToolDefinition | undefined> {
  const stored = await db()
    .select({
      id: agentPersonaTable.id,
      name: agentPersonaTable.name,
      description: agentPersonaTable.description,
      specialty: agentPersonaTable.specialty,
      mode: agentPersonaTable.mode,
      hidden: agentPersonaTable.hidden,
      enabled: agentPersonaTable.enabled,
    })
    .from(agentPersonaTable)
    .where(eq(agentPersonaTable.tenantId, tenantId))
  const rows = await EditionLimitState.effectivePersonaRows(tenantId, stored)
  const subagents = filterSubagentPersonas(rows)
  if (subagents.length === 0) return undefined
  return buildTaskToolDefinition(
    subagents.map((s) => ({ name: s.name, description: s.description ?? null, specialty: s.specialty ?? null })),
  )
}

export async function resolveGatewayAgentTools(input: {
  tenantId: string
  personaName?: string
  caller: PolicyCaller
}): Promise<GatewayAgentToolsResponse> {
  const [caller, access] = await Promise.all([
    resolveCallerPersona(input.tenantId, input.personaName),
    loadGatewayToolAccess(input.tenantId, input.caller),
  ])
  const { rules, policy } = access

  const enabledTools: GatewayAgentToolDefinition[] = []
  for (const tool of GATEWAY_AGENT_TOOL_CATALOG) {
    if (!gatewayToolOffered(tool.name, caller, rules, policy)) continue
    if (!(await isGatewayToolTenantEnabled(tool.name, input.tenantId))) continue
    enabledTools.push(tool)
  }

  if (delegates(caller) && gatewayToolOffered("task", caller, rules, policy)) {
    const task = await subagentTaskTool(input.tenantId)
    if (task) enabledTools.push(task)
  }

  return { tools: enabledTools.map((tool) => toWireTool(tool, rules)) }
}
