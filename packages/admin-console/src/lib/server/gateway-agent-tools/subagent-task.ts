import { and, eq } from "drizzle-orm"
import { isTaskDelegationAllowed } from "@vindcom/platform-core/agent-persona/task-permission"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { db } from "#db"
import { agentPersonaTable, llmConfigTable } from "#schema"
import { buildTaskToolDefinition } from "./task-tool-definition"
import { parseTaskToolArguments, type TaskToolArgs } from "./task-args"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export { buildTaskToolDefinition }
export { parseTaskToolArguments, taskArgsSchema, type TaskToolArgs } from "./task-args"

type PersonaPermission = Record<string, string | Record<string, string>> | null

export interface CallerPersonaRow {
  permission: PersonaPermission
  mode: string | null
}

export interface SubagentPersonaRow {
  prompt: string
  mode: string | null
}

export interface SubagentModelRow {
  allowedRoleIds: string[]
}

export interface SubagentTaskStore {
  callerPersona(tenantId: string, name: string): Promise<CallerPersonaRow | null>
  enabledSubagent(tenantId: string, name: string): Promise<SubagentPersonaRow | null>
  enabledModel(tenantId: string, providerId: string, modelId: string): Promise<SubagentModelRow | null>
}

export interface SubagentTaskScope {
  tenantId: string
  roleIds: readonly string[]
  callerPersonaName: string
  providerId: string
  modelId: string
}

const SUBAGENT_UNAVAILABLE = "Unknown or unavailable sub-agent"

export const databaseSubagentTaskStore: SubagentTaskStore = {
  async callerPersona(tenantId, name) {
    const [row] = await db()
      .select({ permission: agentPersonaTable.permission, mode: agentPersonaTable.mode })
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
      .limit(1)
    return row ? { permission: (row.permission ?? null) as PersonaPermission, mode: row.mode ?? null } : null
  },
  async enabledSubagent(tenantId, name) {
    const [row] = await db()
      .select({ prompt: agentPersonaTable.prompt, mode: agentPersonaTable.mode })
      .from(agentPersonaTable)
      .where(
        and(
          eq(agentPersonaTable.tenantId, tenantId),
          eq(agentPersonaTable.name, name),
          eq(agentPersonaTable.enabled, true),
          EditionLimitState.excludingPersonas(await EditionLimitState.pausedPersonaIds(tenantId)),
        ),
      )
      .limit(1)
    return row ? { prompt: row.prompt, mode: row.mode ?? null } : null
  },
  async enabledModel(tenantId, providerId, modelId) {
    const [row] = await db()
      .select({ allowedRoleIds: llmConfigTable.allowedRoleIds })
      .from(llmConfigTable)
      .where(
        and(
          eq(llmConfigTable.tenantId, tenantId),
          eq(llmConfigTable.providerId, providerId),
          eq(llmConfigTable.modelId, modelId),
          eq(llmConfigTable.enabled, true),
          EditionLimitState.excludingModels(await EditionLimitState.pausedModelIds(tenantId)),
        ),
      )
      .limit(1)
    return row ? { allowedRoleIds: (row.allowedRoleIds ?? []) as string[] } : null
  },
}

export function taskUserContent(args: TaskToolArgs): string {
  return `[Task: ${args.description}]\n\n${args.prompt}`
}

async function requireDelegation(store: SubagentTaskStore, scope: SubagentTaskScope, subagentType: string) {
  const caller = await store.callerPersona(scope.tenantId, scope.callerPersonaName)
  if (!caller) {
    throw new ApiError(403, "Caller persona not found", "forbidden")
  }
  if (caller.mode === "subagent") {
    throw new ApiError(403, "Sub-agents cannot delegate to other sub-agents", "forbidden")
  }
  if (!isTaskDelegationAllowed(caller.permission, subagentType)) {
    throw new ApiError(403, "Delegation to this sub-agent is not permitted", "forbidden")
  }
}

async function requireSubagent(store: SubagentTaskStore, tenantId: string, subagentType: string) {
  const subagent = await store.enabledSubagent(tenantId, subagentType)
  if (!subagent || subagent.mode === "primary") {
    throw new ApiError(404, SUBAGENT_UNAVAILABLE, "not_found")
  }
  return subagent
}

async function requireModelAccess(store: SubagentTaskStore, scope: SubagentTaskScope) {
  const model = await store.enabledModel(scope.tenantId, scope.providerId, scope.modelId)
  if (!model) {
    throw new ApiError(403, "The model is not available", "forbidden")
  }
  const allowed = model.allowedRoleIds
  if (allowed.length > 0 && !allowed.some((roleId) => scope.roleIds.includes(roleId))) {
    throw new ApiError(403, "The model is not available", "forbidden")
  }
}

export async function resolveSubagentTaskPlan(
  scope: SubagentTaskScope,
  rawArguments: string,
  store: SubagentTaskStore = databaseSubagentTaskStore,
): Promise<GatewayCatalogueApi.AgentTaskPlan> {
  const args = parseTaskToolArguments(rawArguments)
  await requireDelegation(store, scope, args.subagent_type)
  const subagent = await requireSubagent(store, scope.tenantId, args.subagent_type)
  await requireModelAccess(store, scope)
  return {
    subagentType: args.subagent_type,
    systemPrompt: subagent.prompt,
    userContent: taskUserContent(args),
  }
}
