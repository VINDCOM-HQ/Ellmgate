import { and, eq } from "drizzle-orm"
import { generateText, streamText, type LanguageModel } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { isTaskDelegationAllowed } from "@vindcom/platform-core/agent-persona/task-permission"
import { db } from "#db"
import { agentPersonaTable, llmConfigTable } from "#schema"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { readProviderBaseUrl } from "#lib/embedding-model-utils.ts"
import type { GatewayAgentToolContext } from "./execute"
import { buildTaskToolDefinition } from "./task-tool-definition"
import { parseTaskToolArguments, type TaskToolArgs } from "./task-args"

export { buildTaskToolDefinition }
export { parseTaskToolArguments, taskArgsSchema, type TaskToolArgs } from "./task-args"

type ResolvedSubagentTask = {
  args: TaskToolArgs
  subagentPrompt: string
  model: LanguageModel
}

function buildSubagentModel(provider: {
  id: string
  modelId: string
  apiConfig: Record<string, unknown>
}): LanguageModel {
  const baseURL = readProviderBaseUrl(provider.apiConfig)
  if (!baseURL) {
    throw new Error(`Provider ${provider.id} has no base URL configured`)
  }
  const apiKey = typeof provider.apiConfig.apiKey === "string" ? provider.apiConfig.apiKey : undefined
  const sdkProvider = createOpenAICompatible({
    name: provider.id,
    baseURL,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
  })
  return sdkProvider(provider.modelId)
}

async function resolveProviderForModel(
  tenantId: string,
  roleIds: string[],
  providerId: string,
  modelId: string,
): Promise<{ id: string; modelId: string; apiConfig: Record<string, unknown> }> {
  const [llmConfig] = await db()
    .select()
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, tenantId),
        eq(llmConfigTable.providerId, providerId),
        eq(llmConfigTable.modelId, modelId),
        eq(llmConfigTable.enabled, true),
      ),
    )
    .limit(1)

  if (!llmConfig) {
    throw new Error(`Model ${providerId}/${modelId} is not available`)
  }

  const allowedRoles = (llmConfig.allowedRoleIds ?? []) as string[]
  if (allowedRoles.length > 0 && !allowedRoles.some((rid) => roleIds.includes(rid))) {
    throw new Error(`You do not have access to model ${providerId}/${modelId}`)
  }

  const apiConfig = await readTenantField<Record<string, unknown>>(
    llmConfig.providerConfigEnc,
    tenantId,
    {},
    "llm_config.provider_config",
  )

  if (!apiConfig.apiKey && !apiConfig.baseUrl && !apiConfig.baseURL) {
    throw new Error(`Provider ${providerId} has no credentials configured`)
  }

  return { id: providerId, modelId, apiConfig }
}

async function resolveSubagentTask(ctx: GatewayAgentToolContext, rawArguments: string): Promise<ResolvedSubagentTask> {
  if (!ctx.providerId || !ctx.modelId) {
    throw new Error("Model context is required for sub-agent tasks")
  }
  if (!ctx.callerPersonaName) {
    throw new Error("Caller persona is required for sub-agent tasks")
  }

  const args = parseTaskToolArguments(rawArguments)

  const [caller] = await db()
    .select({ permission: agentPersonaTable.permission, mode: agentPersonaTable.mode })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, ctx.tenantId), eq(agentPersonaTable.name, ctx.callerPersonaName)))
    .limit(1)

  if (!caller) {
    throw new Error("Caller persona not found")
  }

  if (caller.mode === "subagent") {
    throw new Error("Sub-agents cannot delegate to other sub-agents")
  }

  const callerPermission = (caller.permission ?? null) as Record<string, string | Record<string, string>> | null
  if (!isTaskDelegationAllowed(callerPermission, args.subagent_type)) {
    throw new Error(`You do not have permission to delegate to "${args.subagent_type}"`)
  }

  const [subagent] = await db()
    .select({
      prompt: agentPersonaTable.prompt,
      mode: agentPersonaTable.mode,
      enabled: agentPersonaTable.enabled,
    })
    .from(agentPersonaTable)
    .where(
      and(
        eq(agentPersonaTable.tenantId, ctx.tenantId),
        eq(agentPersonaTable.name, args.subagent_type),
        eq(agentPersonaTable.enabled, true),
      ),
    )
    .limit(1)

  if (!subagent || subagent.mode === "primary") {
    throw new Error(`Unknown or unavailable sub-agent: ${args.subagent_type}`)
  }

  const provider = await resolveProviderForModel(ctx.tenantId, ctx.roleIds, ctx.providerId, ctx.modelId)
  const model = buildSubagentModel(provider)

  return { args, subagentPrompt: subagent.prompt, model }
}

function taskUserContent(args: TaskToolArgs): string {
  return `[Task: ${args.description}]\n\n${args.prompt}`
}

export async function executeSubagentTask(ctx: GatewayAgentToolContext, rawArguments: string): Promise<string> {
  const { args, subagentPrompt, model } = await resolveSubagentTask(ctx, rawArguments)

  const result = await generateText({
    model,
    system: subagentPrompt,
    messages: [{ role: "user", content: taskUserContent(args) }],
  })

  const text = result.text.trim()
  if (!text) {
    throw new Error("Sub-agent returned an empty response")
  }

  return text
}

export async function executeSubagentTaskStreaming(
  ctx: GatewayAgentToolContext,
  rawArguments: string,
  onDelta: (chunk: string) => void,
): Promise<string> {
  const { args, subagentPrompt, model } = await resolveSubagentTask(ctx, rawArguments)

  const result = streamText({
    model,
    system: subagentPrompt,
    messages: [{ role: "user", content: taskUserContent(args) }],
  })

  let text = ""
  for await (const chunk of result.textStream) {
    text += chunk
    if (chunk.length > 0) {
      onDelta(chunk)
    }
  }

  const trimmed = text.trim()
  if (!trimmed) {
    throw new Error("Sub-agent returned an empty response")
  }

  return trimmed
}
